import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { prisma } from '@/lib/prisma';
import { streamObjectToFile } from '@/lib/object-storage';
import { getCurrentUser, getReviewerCurrentUser, isAdminRole } from '@/lib/auth';
import { verifySignedMediaToken, getCourseSecurityPolicy } from '@/lib/content-security';
import { isStrictTenantMatch } from '@/lib/upload-security';

const PUBLIC_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico']);

function extractExactResourceBasenames(resourcesJson: string | null | undefined, pdfOnly = false): string[] {
  if (!resourcesJson) return [];
  try {
    const parsed = JSON.parse(resourcesJson);
    const urls: string[] = [];
    const list = Array.isArray(parsed)
      ? parsed
      : [
          ...(Array.isArray(parsed?.resourcesList) ? parsed.resourcesList : []),
          ...(Array.isArray(parsed?.subLessons) ? parsed.subLessons : [])
        ];
    for (const item of list) {
      if (item && typeof item.url === 'string' && item.url.trim()) {
        if (pdfOnly && item.type && String(item.type).toUpperCase() !== 'PDF') continue;
        urls.push(path.basename(item.url.split('?')[0].split('#')[0].trim()));
      }
      if (!pdfOnly && item && typeof item.pdfUrl === 'string' && item.pdfUrl.trim()) {
        urls.push(path.basename(item.pdfUrl.split('?')[0].split('#')[0].trim()));
      }
    }
    return urls;
  } catch {
    return [];
  }
}

function isUserAuthorizedForCourse(
  user: any,
  course: { id: string; instructorId: string; organizationId: string | null; reviewedById?: string | null; status: string }
): boolean {
  if (!user) return false;
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.role === 'INSTRUCTOR') {
    if (course.instructorId !== user.id) return false;
    return !course.organizationId || Boolean(user.organizationId && user.organizationId === course.organizationId);
  }
  if (isAdminRole(user.role)) {
    return isStrictTenantMatch(course.organizationId, user);
  }
  if (user.role === 'REVIEWER' || user.role === 'AUDITOR') {
    const tenantOk = course.organizationId
      ? isStrictTenantMatch(course.organizationId, user)
      : course.reviewedById === user.id;
    if (!tenantOk) return false;
    return (
      !course.reviewedById ||
      course.reviewedById === user.id ||
      course.status === 'IN_REVIEW' ||
      course.status === 'PENDING_REVIEW'
    );
  }
  return false;
}

async function authorizeMediaRequest(
  req: NextRequest,
  safeFilename: string
): Promise<{ error: NextResponse | null; isProtected: boolean; allowDownload?: boolean }> {
  const ext = path.extname(safeFilename).toLowerCase();
  const stToken = req.nextUrl.searchParams.get('st_token');
  const dlParam = req.nextUrl.searchParams.get('dl') || req.nextUrl.searchParams.get('download');
  const user = (await getReviewerCurrentUser()) || (await getCurrentUser());

  // 1. Signed media token validation (when st_token is supplied)
  if (stToken) {
    const verification = verifySignedMediaToken(stToken, undefined, undefined, undefined, undefined, safeFilename);
    if (!verification.valid || !verification.payload) {
      return {
        error: NextResponse.json(
          { error: verification.error || 'Invalid or expired signed media token.' },
          { status: 403 }
        ),
        isProtected: true
      };
    }

    const payload = verification.payload;
    const tokenMediaType = payload.mediaType || payload.resourceType;
    if (!tokenMediaType) {
      return {
        error: NextResponse.json({ error: 'Signed media token is missing media type.' }, { status: 403 }),
        isProtected: true
      };
    }

    if ((dlParam === '1' || dlParam === 'true') && !payload.allowDownload) {
      return {
        error: NextResponse.json({ error: 'Download is not permitted for this media.' }, { status: 403 }),
        isProtected: true
      };
    }

    // Bind non-preview / non-verification tokens to the authenticated user session
    const isPreviewVisitor = payload.userId.startsWith('free-preview-visitor');
    const isStealthVerifier = payload.userId.startsWith('verify-');
    if (!isPreviewVisitor && !isStealthVerifier) {
      if (!user) {
        return {
          error: NextResponse.json({ error: 'Authentication required for signed media.' }, { status: 401 }),
          isProtected: true
        };
      }
      if (user.id !== payload.userId && user.role !== 'SUPER_ADMIN') {
        return {
          error: NextResponse.json(
            { error: 'Access Denied: This signed stream URL is bound to another account.' },
            { status: 403 }
          ),
          isProtected: true
        };
      }
    }

    const lesson = await prisma.lesson.findUnique({
      where: { id: payload.lessonId },
      select: {
        id: true,
        videoUrl: true,
        pdfUrl: true,
        fileUrl: true,
        resources: true,
        section: { select: { courseId: true } }
      }
    });
    if (!lesson || lesson.section.courseId !== payload.courseId) {
      return {
        error: NextResponse.json({ error: 'Token lesson or course mismatch.' }, { status: 403 }),
        isProtected: true
      };
    }

    // Enforce exact correspondence between token mediaType and lesson's corresponding media field
    const matchesByType = (() => {
      if (tokenMediaType === 'VIDEO') {
        return Boolean(lesson.videoUrl && path.basename(lesson.videoUrl.split('?')[0]) === safeFilename);
      }
      if (tokenMediaType === 'PDF') {
        if (lesson.pdfUrl && path.basename(lesson.pdfUrl.split('?')[0]) === safeFilename) return true;
        return extractExactResourceBasenames(lesson.resources, true).includes(safeFilename) && ext === '.pdf';
      }
      if (tokenMediaType === 'DOWNLOAD') {
        if (lesson.fileUrl && path.basename(lesson.fileUrl.split('?')[0]) === safeFilename) return true;
        return extractExactResourceBasenames(lesson.resources, false).includes(safeFilename);
      }
      return false;
    })();

    if (!matchesByType) {
      const asset = await prisma.mediaAsset.findFirst({
        where: {
          lessonId: payload.lessonId,
          type: tokenMediaType === 'PDF' ? 'DOCUMENT' : tokenMediaType === 'VIDEO' ? 'VIDEO' : undefined,
          url: `/uploads/videos/${safeFilename}`
        },
        select: { id: true }
      });
      if (!asset) {
        return {
          error: NextResponse.json({ error: 'Token does not authorize this media file or type.' }, { status: 403 }),
          isProtected: true
        };
      }
    }

    return { error: null, isProtected: true, allowDownload: Boolean(payload.allowDownload) };
  }

  // 2. Check whether file is linked to a protected lesson or media asset in DB
  const [linkedLessons, linkedAssets] = await Promise.all([
    prisma.lesson.findMany({
      where: {
        OR: [
          { videoUrl: { contains: safeFilename } },
          { pdfUrl: { contains: safeFilename } },
          { fileUrl: { contains: safeFilename } },
          { resources: { contains: safeFilename } }
        ]
      },
      select: {
        id: true,
        isFree: true,
        allowDownload: true,
        videoUrl: true,
        pdfUrl: true,
        fileUrl: true,
        resources: true,
        section: {
          select: {
            course: {
              select: {
                id: true,
                instructorId: true,
                organizationId: true,
                reviewedById: true,
                status: true,
                accessType: true,
                accessDays: true
              }
            }
          }
        }
      },
      take: 10
    }),
    prisma.mediaAsset.findMany({
      where: {
        OR: [
          { url: `/uploads/videos/${safeFilename}` },
          { url: { endsWith: `/${safeFilename}` } }
        ]
      },
      select: { id: true, uploadedBy: true, courseId: true, lessonId: true },
      take: 10
    })
  ]);

  // Intentional public-image policy: unlinked storefront/course-thumbnail images (not attached to any lesson or course)
  // are served publicly, while any image linked to a lesson or course requires full authorization.
  const isPublicImage = PUBLIC_IMAGE_EXTENSIONS.has(ext) && linkedLessons.length === 0 && linkedAssets.every((a) => !a.courseId && !a.lessonId);
  if (isPublicImage) {
    return { error: null, isProtected: false, allowDownload: true };
  }

  if (!user) {
    return {
      error: NextResponse.json({ error: 'Signed media token or authentication required.' }, { status: 401 }),
      isProtected: true
    };
  }

  if (user.role === 'SUPER_ADMIN') {
    return { error: null, isProtected: true, allowDownload: true };
  }

  const isExplicitDownload = dlParam === '1' || dlParam === 'true';

  // Filter linkedLessons to exact filename matches (no partial substring false positives)
  const exactLinkedLessons = linkedLessons.filter((l) => {
    const directUrls = [l.videoUrl, l.pdfUrl, l.fileUrl]
      .filter(Boolean)
      .map((u) => path.basename(String(u).split('?')[0].split('#')[0].trim()));
    if (directUrls.includes(safeFilename)) return true;
    return extractExactResourceBasenames(l.resources, false).includes(safeFilename);
  });

  // Check course-specific authorization across linked lessons
  for (const l of exactLinkedLessons) {
    const course = l.section.course;
    const enforceDownloadCheck = async (canDownload: boolean) => {
      if (isExplicitDownload && !canDownload) {
        return {
          error: NextResponse.json({ error: 'Download is not permitted for this media.' }, { status: 403 }),
          isProtected: true
        };
      }
      return { error: null, isProtected: true, allowDownload: canDownload };
    };

    if (l.isFree && course.status === 'PUBLISHED') {
      const policy = await getCourseSecurityPolicy(course.id);
      const canDownload = Boolean(l.allowDownload && (ext === '.pdf' ? policy.allowPdfDownload : policy.allowVideoDownload));
      return enforceDownloadCheck(canDownload);
    }
    if (isUserAuthorizedForCourse(user, course)) {
      return enforceDownloadCheck(true);
    }
    if (user.role === 'STUDENT') {
      const [enrollment, entitlement] = await Promise.all([
        prisma.enrollment.findUnique({
          where: { userId_courseId: { userId: user.id, courseId: course.id } },
          select: { status: true, enrolledAt: true }
        }),
        prisma.entitlement.findUnique({
          where: { userId_courseId: { userId: user.id, courseId: course.id } },
          select: { status: true, expiresAt: true }
        })
      ]);
      const now = new Date();
      let hasEnrollment = Boolean(enrollment && enrollment.status === 'ACTIVE');
      if (hasEnrollment && course.accessType === 'LIMITED_DAYS' && course.accessDays && enrollment) {
        const expiryDate = new Date(enrollment.enrolledAt);
        expiryDate.setDate(expiryDate.getDate() + Number(course.accessDays));
        if (now > expiryDate) {
          hasEnrollment = false;
        }
      }
      const hasEntitlement = entitlement && entitlement.status === 'ACTIVE' && (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now);
      if (hasEnrollment || hasEntitlement) {
        const policy = await getCourseSecurityPolicy(course.id);
        const canDownload = Boolean(l.allowDownload && (ext === '.pdf' ? policy.allowPdfDownload : policy.allowVideoDownload));
        return enforceDownloadCheck(canDownload);
      }
    }
  }

  // Check MediaAsset ownership / course ownership if no lesson matched
  if (exactLinkedLessons.length === 0 && linkedAssets.length > 0) {
    for (const asset of linkedAssets) {
      if (asset.courseId || asset.lessonId) {
        let course: {
          id: string;
          instructorId: string;
          organizationId: string | null;
          reviewedById?: string | null;
          status: string;
        } | null = null;
        if (asset.courseId) {
          course = await prisma.course.findUnique({
            where: { id: asset.courseId },
            select: { id: true, instructorId: true, organizationId: true, reviewedById: true, status: true }
          });
        } else if (asset.lessonId) {
          const lesson = await prisma.lesson.findUnique({
            where: { id: asset.lessonId },
            select: {
              section: {
                select: {
                  course: {
                    select: { id: true, instructorId: true, organizationId: true, reviewedById: true, status: true }
                  }
                }
              }
            }
          });
          course = lesson?.section?.course || null;
        }
        if (course && isUserAuthorizedForCourse(user, course)) {
          return { error: null, isProtected: true, allowDownload: true };
        }
      } else if (asset.uploadedBy === user.id) {
        // Uploader shortcut applies only to genuinely unlinked personal-library assets
        return { error: null, isProtected: true, allowDownload: true };
      }
    }
  }

  return {
    error: NextResponse.json(
      { error: 'Access Denied: You do not have permission to access this protected media.' },
      { status: 403 }
    ),
    isProtected: true
  };
}

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const runtime = 'nodejs';

const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.3gp': 'video/3gpp',
  '.avi': 'video/x-msvideo',
  '.ogg': 'video/ogg',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'application/octet-stream'
};

async function resolveMediaFile(inputFilename: string): Promise<{
  filePath: string;
  contentType: string;
  fileSize: number;
} | null> {
  let decoded = inputFilename;
  try {
    decoded = decodeURIComponent(inputFilename);
  } catch {}
  const safeFilename = path.basename(decoded);
  const ext = path.extname(safeFilename).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';

  // 1. Check local public uploads directory
  let filePath = path.join(process.cwd(), 'public', 'uploads', 'videos', safeFilename);
  let fileExists = fs.existsSync(filePath);

  // 2. Fallback to os.tmpdir() (for serverless environments like Vercel)
  if (!fileExists) {
    const tmpPath = path.join(os.tmpdir(), safeFilename);
    if (fs.existsSync(tmpPath)) {
      filePath = tmpPath;
      fileExists = true;
    }
  }

  // 3. Fallback to exact-match MediaAsset table (no fuzzy/partial name matching)
  if (!fileExists) {
    try {
      const asset = await prisma.mediaAsset.findFirst({
        where: {
          data: { not: null },
          OR: [
            { url: `/uploads/videos/${safeFilename}` },
            { url: { endsWith: `/${safeFilename}` } }
          ]
        },
        select: { data: true }
      });

      if (asset?.data) {
        const tmpPath = path.join(os.tmpdir(), safeFilename);
        const tempWritePath = `${tmpPath}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
        if (asset.data.startsWith('OBJECT_STORAGE:')) {
          const streamed = await streamObjectToFile(asset.data.slice('OBJECT_STORAGE:'.length), tempWritePath).catch(() => false);
          if (streamed) {
            try {
              await fs.promises.rename(tempWritePath, tmpPath);
            } catch {
              await fs.promises.unlink(tempWritePath).catch(() => {});
            }
            filePath = tmpPath;
            fileExists = true;
          }
        } else {
          const buf = Buffer.from(asset.data, 'base64');
          await fs.promises.writeFile(tempWritePath, buf).catch(() => {});
          try {
            await fs.promises.rename(tempWritePath, tmpPath);
          } catch {
            await fs.promises.unlink(tempWritePath).catch(() => {});
          }
          filePath = tmpPath;
          fileExists = true;
        }
      }
    } catch {}
  }

  // 4. Fallback to VideoUploadChunk table (for large/chunked videos up to 500MB)
  if (!fileExists) {
    try {
      const chunks = await prisma.videoUploadChunk.findMany({
        where: {
          OR: [
            { fileName: safeFilename },
            { uploadId: safeFilename }
          ]
        },
        orderBy: { chunkIndex: 'asc' },
        select: { data: true }
      });

      if (chunks && chunks.length > 0) {
        const tmpPath = path.join(os.tmpdir(), safeFilename);
        const tempWritePath = `${tmpPath}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
        const writeStream = fs.createWriteStream(tempWritePath);
        for (const c of chunks) {
          const chunkBuf = Buffer.from(c.data, 'base64');
          await new Promise<void>((resolve) => {
            if (!writeStream.write(chunkBuf)) {
              writeStream.once('drain', resolve);
            } else {
              process.nextTick(resolve);
            }
          });
        }
        await new Promise<void>((resolve) => writeStream.end(resolve));

        try {
          await fs.promises.rename(tempWritePath, tmpPath);
        } catch {
          await fs.promises.unlink(tempWritePath).catch(() => {});
        }
        filePath = tmpPath;
        fileExists = fs.existsSync(filePath);
      }
    } catch {}
  }

  if (!fileExists || !fs.existsSync(filePath)) {
    return null;
  }

  const stat = fs.statSync(filePath);
  return {
    filePath,
    contentType,
    fileSize: stat.size
  };
}

export async function HEAD(
  req: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await params;
    if (!filename) {
      return new NextResponse(null, { status: 400 });
    }

    const safeFilename = path.basename(filename);
    const { error: authErr, isProtected } = await authorizeMediaRequest(req, safeFilename);
    if (authErr) return authErr;
    const media = await resolveMediaFile(safeFilename);

    if (!media) {
      return new NextResponse(null, { status: 404 });
    }

    const isSvg = path.extname(safeFilename).toLowerCase() === '.svg';
    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(media.fileSize),
      'Content-Type': media.contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isProtected
        ? 'private, no-store, no-cache, must-revalidate, max-age=0'
        : 'public, max-age=86400, stale-while-revalidate=43200',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept'
    };
    if (isProtected) {
      headers['Pragma'] = 'no-cache';
    }
    if (isSvg) {
      headers['Content-Disposition'] = `attachment; filename="${safeFilename}"`;
      headers['Content-Security-Policy'] = 'sandbox';
    }

    return new NextResponse(null, {
      status: 200,
      headers
    });
  } catch {
    return new NextResponse(null, { status: 500 });
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await params;
    if (!filename) {
      return NextResponse.json({ error: 'Filename is required' }, { status: 400 });
    }

    const safeFilename = path.basename(filename);
    const { error: authErr, isProtected } = await authorizeMediaRequest(req, safeFilename);
    if (authErr) return authErr;
    const media = await resolveMediaFile(safeFilename);

    if (!media) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const { filePath, contentType, fileSize } = media;
    const rangeHeader = req.headers.get('range');
    const isSvg = path.extname(safeFilename).toLowerCase() === '.svg';

    const commonHeaders: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isProtected
        ? 'private, no-store, no-cache, must-revalidate, max-age=0'
        : 'public, max-age=86400, stale-while-revalidate=43200',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept'
    };
    if (isProtected) {
      commonHeaders['Pragma'] = 'no-cache';
    }
    if (isSvg) {
      commonHeaders['Content-Disposition'] = `attachment; filename="${safeFilename}"`;
      commonHeaders['Content-Security-Policy'] = 'sandbox';
    }

    // Handle HTTP Range Requests (essential for HTML5 video seeking & buffering)
    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const parts = rangeHeader.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (start >= fileSize || end >= fileSize || start > end) {
        return new NextResponse(null, {
          status: 416,
          headers: {
            ...commonHeaders,
            'Content-Range': `bytes */${fileSize}`
          }
        });
      }

      const chunkSize = end - start + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });

      const webStream = new ReadableStream({
        start(controller) {
          fileStream.on('data', (chunk) => controller.enqueue(chunk));
          fileStream.on('end', () => controller.close());
          fileStream.on('error', (err) => controller.error(err));
        },
        cancel() {
          fileStream.destroy();
        }
      });

      return new NextResponse(webStream as any, {
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Content-Length': String(chunkSize)
        }
      });
    }

    // Full file response
    const fileStream = fs.createReadStream(filePath);
    const webStream = new ReadableStream({
      start(controller) {
        fileStream.on('data', (chunk) => controller.enqueue(chunk));
        fileStream.on('end', () => controller.close());
        fileStream.on('error', (err) => controller.error(err));
      },
      cancel() {
        fileStream.destroy();
      }
    });

    return new NextResponse(webStream as any, {
      status: 200,
      headers: {
        ...commonHeaders,
        'Content-Length': String(fileSize)
      }
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to serve media file' },
      { status: 500 }
    );
  }
}
