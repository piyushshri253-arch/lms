import { NextRequest, NextResponse } from 'next/server';
import { isAdminRole } from '@/lib/auth';
import {
  requireUploadAuth,
  verifyTargetCourseAndLesson,
  validateUploadedFileContent,
  isStrictTenantMatch,
  parseFormDataWithLimit,
  PayloadTooLargeError
} from '@/lib/upload-security';
import { prisma } from '@/lib/prisma';
import { ensureVideoUploadDir } from '@/lib/mediaStorage';
import fs from 'fs';
import path from 'path';
import os from 'os';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const runtime = 'nodejs';

const DANGEROUS_EXTENSIONS = ['.exe', '.bat', '.cmd', '.sh', '.vbs', '.msi', '.dll', '.com', '.scr', '.pif'];
const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ogg'];
const MAX_TOTAL_CHUNKS = 500;
const MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MB per chunk
const MAX_TOTAL_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB per video upload
const OWNER_SETTING_PREFIX = 'upload_chunk_owner_';
const FINALIZE_LOCK_PREFIX = 'upload_chunk_finalize_';

interface UploadOwnerMeta {
  userId: string;
  organizationId: string | null;
  totalChunks: number;
  fileName: string;
  createdAt: string;
  finalized?: boolean;
  finalizedUrl?: string;
  finalizedAssetId?: string | null;
}

async function getUploadOwner(uploadId: string): Promise<UploadOwnerMeta | null> {
  const row = await prisma.platformSetting.findUnique({
    where: { key: `${OWNER_SETTING_PREFIX}${uploadId}` }
  });
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as UploadOwnerMeta;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireUploadAuth();
    if (auth.error) return auth.error;
    const user = auth.user;

    const { searchParams } = new URL(req.url);
    const uploadId = (searchParams.get('uploadId') || '').replace(/[^a-zA-Z0-9_\-]/g, '');

    if (!uploadId) {
      return NextResponse.json({ error: 'uploadId is required' }, { status: 400 });
    }

    const owner = await getUploadOwner(uploadId);
    const chunks = await prisma.videoUploadChunk.findMany({
      where: { uploadId },
      select: { chunkIndex: true, totalChunks: true, sizeBytes: true, fileName: true },
      orderBy: { chunkIndex: 'asc' }
    });

    if (owner) {
      const isOwner = owner.userId === user.id;
      const isSuperAdmin = user.role === 'SUPER_ADMIN';
      const isTenantAdmin = isAdminRole(user.role) && isStrictTenantMatch(owner.organizationId, user);
      if (!isOwner && !isSuperAdmin && !isTenantAdmin) {
        return NextResponse.json({ error: 'Forbidden: You do not own this upload.' }, { status: 403 });
      }
    } else if (chunks.length > 0 && user.role !== 'SUPER_ADMIN') {
      return NextResponse.json({ error: 'Forbidden: Upload ownership could not be verified.' }, { status: 403 });
    }

    const totalChunks = chunks[0]?.totalChunks || owner?.totalChunks || 0;
    const uploadedIndices = chunks.map((c) => c.chunkIndex);

    return NextResponse.json({
      success: true,
      uploadId,
      totalChunks,
      uploadedCount: chunks.length,
      uploadedIndices,
      isComplete: chunks.length > 0 && chunks.length >= totalChunks
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Status check failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireUploadAuth();
    if (auth.error) return auth.error;
    const user = auth.user;

    let formData: FormData;
    try {
      formData = await parseFormDataWithLimit(req, MAX_CHUNK_BYTES + 1024 * 1024);
    } catch (err: any) {
      if (err instanceof PayloadTooLargeError) {
        return NextResponse.json(
          { error: `Request exceeds maximum chunk payload limit of ${MAX_CHUNK_BYTES / (1024 * 1024)} MB.` },
          { status: 413 }
        );
      }
      throw err;
    }
    const chunkFile = formData.get('chunk') as File | null;
    const uploadId = ((formData.get('uploadId') as string) || '').replace(/[^a-zA-Z0-9_\-]/g, '');
    const rawChunkIndex = formData.get('chunkIndex') as string | null;
    const rawTotalChunks = formData.get('totalChunks') as string | null;
    const chunkIndex = rawChunkIndex !== null ? Number(rawChunkIndex) : 0;
    const totalChunks = rawTotalChunks !== null ? Number(rawTotalChunks) : 1;
    const originalFileName = ((formData.get('fileName') as string) || 'video.mp4').trim();
    const customTitle = formData.get('title') as string | null;
    const rawLessonId = formData.get('lessonId') as string | null;
    const rawCourseId = formData.get('courseId') as string | null;
    const durationSeconds = Number(formData.get('durationSeconds')) || 600;
    const durationText = (formData.get('durationText') as string) || '10:00';

    if (!chunkFile || !uploadId) {
      return NextResponse.json({ error: 'Chunk data and uploadId are required.' }, { status: 400 });
    }

    // Validate chunkIndex and totalChunks strictly
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_TOTAL_CHUNKS) {
      return NextResponse.json(
        { error: `totalChunks must be an integer between 1 and ${MAX_TOTAL_CHUNKS}.` },
        { status: 400 }
      );
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      return NextResponse.json(
        { error: `chunkIndex must be an integer between 0 and ${totalChunks - 1}.` },
        { status: 400 }
      );
    }

    const ext = (path.extname(originalFileName) || '.mp4').toLowerCase();
    if (DANGEROUS_EXTENSIONS.includes(ext) || !ALLOWED_VIDEO_EXTENSIONS.includes(ext)) {
      return NextResponse.json(
        { error: 'Unsupported or disallowed file extension. Allowed video formats: mp4, webm, mov, m4v, mkv, avi, ogg.' },
        { status: 400 }
      );
    }

    // Verify course & lesson ownership BEFORE storing any chunk or attaching media
    const targetCheck = await verifyTargetCourseAndLesson(user, rawCourseId, rawLessonId);
    if (targetCheck.error) return targetCheck.error;
    const { validCourseId, validLessonId } = targetCheck;

    // Bind uploadId to initiating user and organization (atomic create prevents concurrent overwrite)
    let existingOwner = await getUploadOwner(uploadId);
    if (!existingOwner) {
      const orphanChunkCount = await prisma.videoUploadChunk.count({ where: { uploadId } });
      if (orphanChunkCount > 0 && user.role !== 'SUPER_ADMIN') {
        return NextResponse.json(
          { error: 'Forbidden: Cannot append chunks to an existing unowned uploadId.' },
          { status: 403 }
        );
      }
      const ownerPayload: UploadOwnerMeta = {
        userId: user.id,
        organizationId: user.organizationId || null,
        totalChunks,
        fileName: originalFileName,
        createdAt: new Date().toISOString()
      };
      try {
        await prisma.platformSetting.create({
          data: { key: `${OWNER_SETTING_PREFIX}${uploadId}`, value: JSON.stringify(ownerPayload) }
        });
        existingOwner = ownerPayload;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          existingOwner = await getUploadOwner(uploadId);
        } else {
          throw err;
        }
      }
    }

    if (existingOwner) {
      if (existingOwner.userId !== user.id && user.role !== 'SUPER_ADMIN') {
        return NextResponse.json(
          { error: 'Forbidden: This uploadId belongs to another user.' },
          { status: 403 }
        );
      }
      if (!isStrictTenantMatch(existingOwner.organizationId, user)) {
        return NextResponse.json(
          { error: 'Forbidden: Cross-tenant upload access is not permitted.' },
          { status: 403 }
        );
      }
      if (existingOwner.totalChunks !== totalChunks) {
        return NextResponse.json(
          { error: 'totalChunks does not match the initial upload session.' },
          { status: 400 }
        );
      }
      if (existingOwner.fileName !== originalFileName) {
        return NextResponse.json(
          { error: 'fileName does not match the initial upload session.' },
          { status: 400 }
        );
      }
      if (existingOwner.finalized && existingOwner.finalizedUrl) {
        return NextResponse.json({
          success: true,
          complete: true,
          alreadyFinalized: true,
          message: 'Upload already finalized.',
          videoUrl: existingOwner.finalizedUrl,
          fileName: originalFileName,
          durationText,
          durationSeconds
        });
      }
    }

    // 1. Read & validate chunk size
    const chunkArrayBuffer = await chunkFile.arrayBuffer();
    const chunkBuffer = Buffer.from(chunkArrayBuffer);
    if (chunkBuffer.length === 0) {
      return NextResponse.json({ error: 'Chunk file cannot be empty.' }, { status: 400 });
    }
    if (chunkBuffer.length > MAX_CHUNK_BYTES) {
      return NextResponse.json(
        { error: `Chunk exceeds maximum allowed size of ${MAX_CHUNK_BYTES / (1024 * 1024)} MB.` },
        { status: 413 }
      );
    }

    // Enforce cumulative upload quota
    const existingSizeAgg = await prisma.videoUploadChunk.aggregate({
      where: {
        uploadId,
        chunkIndex: { not: chunkIndex }
      },
      _sum: { sizeBytes: true }
    });
    const cumulativeBytes = (existingSizeAgg._sum.sizeBytes || 0) + chunkBuffer.length;
    if (cumulativeBytes > MAX_TOTAL_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `Total upload exceeds maximum quota of ${MAX_TOTAL_UPLOAD_BYTES / (1024 * 1024)} MB.` },
        { status: 413 }
      );
    }

    const chunkBase64 = chunkBuffer.toString('base64');

    // 2. Persist chunk in central database (Supabase PostgreSQL)
    await prisma.videoUploadChunk.upsert({
      where: {
        uploadId_chunkIndex: {
          uploadId,
          chunkIndex
        }
      },
      update: {
        data: chunkBase64,
        sizeBytes: chunkBuffer.length,
        fileName: originalFileName,
        totalChunks
      },
      create: {
        uploadId,
        chunkIndex,
        totalChunks,
        data: chunkBase64,
        sizeBytes: chunkBuffer.length,
        fileName: originalFileName
      }
    });

    // 3. Local /tmp cache write (best-effort fast caching on current instance)
    try {
      const tempBaseDir = path.join(os.tmpdir(), 'morena_video_chunks');
      const uploadChunkDir = path.join(tempBaseDir, uploadId);
      if (!fs.existsSync(uploadChunkDir)) {
        await fs.promises.mkdir(uploadChunkDir, { recursive: true });
      }
      const chunkPath = path.join(uploadChunkDir, `chunk_${String(chunkIndex).padStart(5, '0')}`);
      await fs.promises.writeFile(chunkPath, chunkBuffer);
    } catch {}

    // 4. Count how many chunks have arrived for this upload in the database
    const uploadedChunksCount = await prisma.videoUploadChunk.count({
      where: { uploadId }
    });

    if (uploadedChunksCount < totalChunks) {
      return NextResponse.json({
        success: true,
        complete: false,
        chunkIndex,
        totalChunks,
        uploadedChunks: uploadedChunksCount
      });
    }

    // 5. All chunks are present in DB! Acquire recoverable idempotent finalization lock
    const lockKey = `${FINALIZE_LOCK_PREFIX}${uploadId}`;
    const LOCK_TTL_MS = 2 * 60 * 1000;
    const acquireLock = async (): Promise<boolean> => {
      const lockValue = JSON.stringify({ status: 'IN_PROGRESS', expiresAt: Date.now() + LOCK_TTL_MS });
      try {
        await prisma.platformSetting.create({ data: { key: lockKey, value: lockValue } });
        return true;
      } catch (lockErr: any) {
        if (lockErr?.code !== 'P2002') throw lockErr;
        const existingLock = await prisma.platformSetting.findUnique({ where: { key: lockKey } });
        let isStale = false;
        if (existingLock?.value) {
          try {
            const parsed = JSON.parse(existingLock.value);
            if (typeof parsed.expiresAt === 'number' && parsed.expiresAt < Date.now()) {
              isStale = true;
            }
          } catch {
            isStale = true;
          }
        }
        if (isStale) {
          await prisma.platformSetting.delete({ where: { key: lockKey } }).catch(() => {});
          try {
            await prisma.platformSetting.create({ data: { key: lockKey, value: lockValue } });
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }
    };

    const acquired = await acquireLock();
    if (!acquired) {
      const latestOwner = await getUploadOwner(uploadId);
      if (latestOwner?.finalized && latestOwner.finalizedUrl) {
        return NextResponse.json({
          success: true,
          complete: true,
          alreadyFinalized: true,
          message: 'Video already finalized.',
          videoUrl: latestOwner.finalizedUrl,
          fileName: originalFileName,
          durationText,
          durationSeconds
        });
      }
      return NextResponse.json(
        { success: true, complete: false, message: 'Finalization already in progress.' },
        { status: 202 }
      );
    }

    try {
      const allChunks = await prisma.videoUploadChunk.findMany({
        where: { uploadId },
        orderBy: { chunkIndex: 'asc' },
        select: { chunkIndex: true, data: true, sizeBytes: true }
      });

      const presentIndices = new Set(allChunks.map((c) => c.chunkIndex));
      const missingIndices: number[] = [];
      for (let i = 0; i < totalChunks; i++) {
        if (!presentIndices.has(i)) {
          missingIndices.push(i);
        }
      }

      if (missingIndices.length > 0) {
        return NextResponse.json({
          success: true,
          complete: false,
          chunkIndex,
          totalChunks,
          uploadedChunks: allChunks.length,
          missingChunks: missingIndices,
          message: 'Waiting for remaining chunks to arrive.'
        });
      }

      const bufferParts = allChunks.map((c) => Buffer.from(c.data, 'base64'));
      const finalBuffer = Buffer.concat(bufferParts);

      if (finalBuffer.length > MAX_TOTAL_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: `Assembled upload exceeds maximum quota of ${MAX_TOTAL_UPLOAD_BYTES / (1024 * 1024)} MB.` },
          { status: 413 }
        );
      }

      // Validate actual assembled file content (magic bytes)
      const contentCheck = validateUploadedFileContent(finalBuffer, ext);
      if (!contentCheck.valid) {
        return NextResponse.json({ error: contentCheck.error }, { status: 400 });
      }

      const rawBaseName = path.parse(originalFileName).name;
      const cleanBase =
        rawBaseName
          .replace(/[^a-zA-Z0-9_\-\.\s]/g, '')
          .trim()
          .replace(/\s+/g, '_') || 'lecture_video';
      const safeFilename = `${Date.now()}_${cleanBase}${ext}`;
      const publicVideoUrl = `/uploads/videos/${safeFilename}`;

      await prisma.videoUploadChunk.updateMany({
        where: { uploadId },
        data: { fileName: safeFilename }
      });

      let persistedToDisk = false;
      try {
        const uploadDir = ensureVideoUploadDir();
        const filePath = path.join(uploadDir, safeFilename);
        await fs.promises.writeFile(filePath, finalBuffer);
        persistedToDisk = true;
      } catch {}

      try {
        const tmpPath = path.join(os.tmpdir(), safeFilename);
        await fs.promises.writeFile(tmpPath, finalBuffer);
        persistedToDisk = true;
      } catch {}

      const base64Data = finalBuffer.length <= 10 * 1024 * 1024 ? finalBuffer.toString('base64') : null;
      if (!persistedToDisk && !base64Data) {
        return NextResponse.json({ error: 'Failed to persist assembled video file.' }, { status: 500 });
      }

      try {
        const tempBaseDir = path.join(os.tmpdir(), 'morena_video_chunks');
        const uploadChunkDir = path.join(tempBaseDir, uploadId);
        await fs.promises.rm(uploadChunkDir, { recursive: true, force: true }).catch(() => {});
      } catch {}

      const assetName = customTitle || originalFileName.replace(ext, '');

      if (validLessonId) {
        await prisma.lesson.update({
          where: { id: validLessonId },
          data: {
            videoUrl: publicVideoUrl,
            type: 'VIDEO',
            duration: durationText,
            durationSeconds: durationSeconds
          }
        });
      }

      const mediaAsset = await prisma.mediaAsset.create({
        data: {
          name: assetName,
          url: publicVideoUrl,
          type: 'VIDEO',
          provider: 'DIRECT_UPLOAD',
          format: ext.replace('.', '') || 'mp4',
          sizeBytes: finalBuffer.length,
          durationSeconds,
          durationText,
          status: 'READY',
          uploadedBy: user.id,
          uploadedByUser: `${user.name} (${user.role})`,
          courseId: validCourseId,
          lessonId: validLessonId,
          data: base64Data
        }
      });

      if (existingOwner) {
        await prisma.platformSetting.update({
          where: { key: `${OWNER_SETTING_PREFIX}${uploadId}` },
          data: {
            value: JSON.stringify({
              ...existingOwner,
              finalized: true,
              finalizedUrl: publicVideoUrl,
              finalizedAssetId: mediaAsset.id
            })
          }
        });
      }

      return NextResponse.json({
        success: true,
        complete: true,
        message: 'Video uploaded and assembled successfully.',
        videoUrl: publicVideoUrl,
        fileName: originalFileName,
        durationText,
        durationSeconds,
        asset: mediaAsset
      });
    } finally {
      await prisma.platformSetting.delete({ where: { key: lockKey } }).catch(() => {});
    }
  } catch (err: any) {
    console.error('Chunk upload error:', err);
    return NextResponse.json(
      { error: err.message || 'Chunk upload failed' },
      { status: 500 }
    );
  }
}
