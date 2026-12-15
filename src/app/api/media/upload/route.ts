import { NextRequest, NextResponse } from 'next/server';
import {
  requireUploadAuth,
  verifyTargetCourseAndLesson,
  validateUploadedFileContent,
  parseFormDataWithLimit,
  PayloadTooLargeError
} from '@/lib/upload-security';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const runtime = 'nodejs';
import { prisma } from '@/lib/prisma';
import {
  SUPPORTED_VIDEO_EXTENSIONS,
  MAX_VIDEO_SIZE_BYTES,
  analyzeExternalVideoSource,
  ensureVideoUploadDir
} from '@/lib/mediaStorage';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ALL_SUPPORTED_EXTENSIONS = Array.from(
  new Set([
    ...SUPPORTED_VIDEO_EXTENSIONS,
    '.mp4',
    '.mov',
    '.m4v',
    '.webm',
    '.mkv',
    '.3gp',
    '.avi',
    '.ogg',
    '.wmv',
    '.flv',
    '.ts',
    '.m3u8',
    '.pdf',
    '.doc',
    '.docx',
    '.dot',
    '.dotx',
    '.odt',
    '.ott',
    '.rtf',
    '.txt',
    '.wps',
    '.ppt',
    '.pptx',
    '.pps',
    '.ppsx',
    '.odp',
    '.xls',
    '.xlsx',
    '.xlsm',
    '.csv',
    '.tsv',
    '.ods',
    '.zip',
    '.rar',
    '.7z',
    '.tar',
    '.gz',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.gif',
    '.bmp',
    '.ico',
    '.mp3',
    '.wav',
    '.aac',
    '.m4a',
    '.json',
    '.md'
  ])
);

const DANGEROUS_EXTENSIONS = ['.exe', '.bat', '.cmd', '.sh', '.vbs', '.msi', '.dll', '.com', '.scr', '.pif'];

export async function POST(req: NextRequest) {
  try {
    const auth = await requireUploadAuth();
    if (auth.error) return auth.error;
    const user = auth.user;

    const contentType = req.headers.get('content-type') || '';

    // Check if multipart form data (direct file upload from PC / Mobile Phone)
    if (contentType.includes('multipart/form-data')) {
      let formData: FormData;
      try {
        formData = await parseFormDataWithLimit(req, MAX_VIDEO_SIZE_BYTES + 2 * 1024 * 1024);
      } catch (err: any) {
        if (err instanceof PayloadTooLargeError) {
          return NextResponse.json(
            { error: 'Request payload exceeds maximum 500MB upload limit.' },
            { status: 413 }
          );
        }
        throw err;
      }
      const file = formData.get('file') as File | null;
      const rawLessonId = formData.get('lessonId') as string | null;
      const rawCourseId = formData.get('courseId') as string | null;
      const customTitle = formData.get('title') as string | null;
      const durationSeconds = Number(formData.get('durationSeconds')) || 600;
      const durationText =
        (formData.get('durationText') as string) ||
        `${String(Math.floor(durationSeconds / 60)).padStart(2, '0')}:${String(
          Math.floor(durationSeconds % 60)
        ).padStart(2, '0')}`;

      if (!file) {
        return NextResponse.json({ error: 'No file provided for upload.' }, { status: 400 });
      }

      if (file.size > MAX_VIDEO_SIZE_BYTES) {
        return NextResponse.json(
          {
            error: `File size (${(file.size / (1024 * 1024)).toFixed(
              1
            )}MB) exceeds maximum limit of 500MB.`
          },
          { status: 413 }
        );
      }

      const ext = (path.extname(file.name) || '').toLowerCase();
      if (DANGEROUS_EXTENSIONS.includes(ext) || (ext && !ALL_SUPPORTED_EXTENSIONS.includes(ext))) {
        return NextResponse.json(
          { error: 'Unsupported or disallowed file extension.' },
          { status: 400 }
        );
      }

      // Verify course & lesson ownership BEFORE writing files or creating media records
      const targetCheck = await verifyTargetCourseAndLesson(user, rawCourseId, rawLessonId);
      if (targetCheck.error) return targetCheck.error;
      const { validCourseId, validLessonId } = targetCheck;

      const buffer = Buffer.from(await file.arrayBuffer());
      const contentCheck = validateUploadedFileContent(buffer, ext, file.type);
      if (!contentCheck.valid) {
        return NextResponse.json({ error: contentCheck.error }, { status: 400 });
      }

      // Classify strictly from validated extension (never trust client-supplied file.type)
      const isVideoFile =
        SUPPORTED_VIDEO_EXTENSIONS.includes(ext) ||
        ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.3gp', '.avi', '.ogg', '.wmv', '.flv', '.ts', '.m3u8'].includes(ext);
      const isImageFile = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico'].includes(ext);
      const isDocFile = !isVideoFile && !isImageFile;

      const rawBaseName = path.parse(file.name).name;
      const cleanBase = rawBaseName
        .replace(/[^a-zA-Z0-9_\-\.\s]/g, '')
        .trim()
        .replace(/\s+/g, '_') || (isVideoFile ? 'lecture' : 'resource');
      const safeFilename = `${Date.now()}_${cleanBase}${ext || (isVideoFile ? '.mp4' : '.doc')}`;
      const fileChecksum = crypto.createHash('sha256').update(buffer).digest('hex');

      const publicVideoUrl = `/uploads/videos/${safeFilename}`;

      let persistedToDisk = false;
      try {
        const uploadDir = ensureVideoUploadDir();
        const filePath = path.join(uploadDir, safeFilename);
        await fs.promises.writeFile(filePath, buffer);
        persistedToDisk = true;
      } catch {
        try {
          const tmpPath = path.join(os.tmpdir(), safeFilename);
          await fs.promises.writeFile(tmpPath, buffer);
          persistedToDisk = true;
        } catch {}
      }

      const base64Data = buffer.length <= 50 * 1024 * 1024 ? buffer.toString('base64') : null;
      if (!persistedToDisk && !base64Data) {
        return NextResponse.json({ error: 'Failed to persist uploaded file.' }, { status: 500 });
      }

      const assetName = customTitle || file.name.replace(ext, '');

      const mediaAsset = await prisma.mediaAsset.create({
        data: {
          name: assetName,
          url: publicVideoUrl,
          type: isImageFile ? 'IMAGE' : isDocFile ? 'DOCUMENT' : 'VIDEO',
          provider: 'DIRECT_UPLOAD',
          format: (ext || '').replace('.', '') || (isVideoFile ? 'mp4' : 'doc'),
          checksum: fileChecksum,
          sizeBytes: file.size,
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

      if (validLessonId) {
        const existingLesson = await prisma.lesson.findUnique({
          where: { id: validLessonId },
          select: { id: true, videoUrl: true, type: true, resources: true }
        });
        if (!existingLesson) {
          return NextResponse.json({ error: 'Target lesson disappeared during upload.' }, { status: 404 });
        }

        let updatedResourcesStr: string | undefined = undefined;
        if (isDocFile) {
          let parsed: any = null;
          try {
            parsed = JSON.parse(existingLesson.resources || '[]');
          } catch {}
          const currentList = Array.isArray(parsed?.resourcesList) ? parsed.resourcesList : [];
          const newRes = {
            id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            url: publicVideoUrl,
            type: ext === '.pdf' ? 'PDF' : ['.zip', '.rar', '.7z'].includes(ext) ? 'ZIP' : isImageFile ? 'IMAGE' : 'DOC',
            sizeBytes: file.size
          };
          updatedResourcesStr = JSON.stringify({
            subLessons: parsed?.subLessons || (Array.isArray(parsed) ? parsed : []),
            videoFileName: parsed?.videoFileName,
            resourceFileName: file.name,
            resourcesList: [...currentList, newRes]
          });
        }

        const newType = isVideoFile
          ? 'VIDEO'
          : existingLesson.videoUrl
          ? existingLesson.type
          : isDocFile
          ? 'PDF'
          : existingLesson.type;

        await prisma.lesson.update({
          where: { id: existingLesson.id },
          data: {
            videoUrl: isVideoFile ? publicVideoUrl : undefined,
            pdfUrl: isDocFile ? publicVideoUrl : undefined,
            fileUrl: !isVideoFile && !isDocFile ? publicVideoUrl : undefined,
            type: newType,
            resources: updatedResourcesStr !== undefined ? updatedResourcesStr : undefined,
            duration: isVideoFile ? durationText : undefined,
            durationSeconds: isVideoFile ? durationSeconds : undefined
          }
        });
      }

      return NextResponse.json({
        success: true,
        message: isVideoFile ? 'Video uploaded and attached successfully.' : 'Resource file uploaded and attached successfully.',
        asset: mediaAsset,
        videoUrl: publicVideoUrl,
        fileName: file.name,
        durationText,
        durationSeconds
      });
    }

    // JSON payload: External Media Source / Stream URL
    const body = await req.json();
    const { url, title, lessonId, courseId, durationSeconds = 720, durationText = '12:00' } = body;

    if (!url) {
      return NextResponse.json({ error: 'Video URL or file is required.' }, { status: 400 });
    }

    const targetCheck = await verifyTargetCourseAndLesson(user, courseId, lessonId);
    if (targetCheck.error) return targetCheck.error;
    const { validCourseId, validLessonId } = targetCheck;

    const analysis = analyzeExternalVideoSource(url);
    if (!analysis.isValid) {
      return NextResponse.json({ error: analysis.errorMessage || 'Invalid video URL.' }, { status: 400 });
    }

    const assetName = title || `${analysis.provider} Lecture Asset`;

    const mediaAsset = await prisma.mediaAsset.create({
      data: {
        name: assetName,
        url: analysis.cleanUrl,
        type: 'VIDEO',
        provider: analysis.provider,
        format: analysis.format || 'stream',
        sizeBytes: 0,
        durationSeconds: Number(durationSeconds) || 720,
        durationText: durationText || '12:00',
        status: 'READY',
        uploadedBy: user.id,
        uploadedByUser: `${user.name} (${user.role})`,
        courseId: validCourseId,
        lessonId: validLessonId
      }
    });

    if (validLessonId) {
      await prisma.lesson.update({
        where: { id: validLessonId },
        data: {
          videoUrl: analysis.cleanUrl,
          type: 'VIDEO',
          duration: durationText || '12:00',
          durationSeconds: Number(durationSeconds) || 720
        }
      });
    }

    return NextResponse.json({
      success: true,
      message: 'External video source connected successfully.',
      asset: mediaAsset,
      videoUrl: analysis.cleanUrl
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to upload media asset.' },
      { status: 500 }
    );
  }
}
