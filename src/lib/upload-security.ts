import { NextRequest, NextResponse } from 'next/server';
import { AuthSessionUser, getCurrentUser, isAdminRole } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

/**
 * Parses multipart/form-data with a hard byte limit enforced both via Content-Length
 * and via a streaming byte counter when Content-Length is absent (chunked transfer).
 */
export async function parseFormDataWithLimit(
  req: NextRequest,
  maxBytes: number
): Promise<FormData> {
  const rawContentLength = Number(req.headers.get('content-length') || 0);
  if (rawContentLength > maxBytes) {
    throw new PayloadTooLargeError(`Request payload exceeds maximum limit of ${maxBytes} bytes.`);
  }
  if (!req.body) {
    return req.formData();
  }

  let received = 0;
  const reader = req.body.getReader();
  const boundedStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        controller.error(
          new PayloadTooLargeError(`Streamed request body exceeds maximum limit of ${maxBytes} bytes.`)
        );
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });

  const boundedReq = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: boundedStream,
    // @ts-expect-error Node fetch Request requires duplex for ReadableStream body
    duplex: 'half'
  });
  return boundedReq.formData();
}

export const AUTHORIZED_UPLOAD_ROLES = [
  'INSTRUCTOR',
  'SUPER_ADMIN',
  'ADMIN',
  'LMS_ADMIN',
  'SALES_ADMIN'
];

export const DISALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.vbs',
  '.msi',
  '.dll',
  '.com',
  '.scr',
  '.pif',
  '.ps1',
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.php',
  '.jsp',
  '.asp',
  '.aspx',
  '.svg'
]);

export function isStrictTenantMatch(
  targetOrgId: string | null | undefined,
  user: AuthSessionUser
): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (!targetOrgId) return false;
  return Boolean(user.organizationId && user.organizationId === targetOrgId);
}

export function canManageCourse(
  user: AuthSessionUser,
  course: { instructorId: string; organizationId: string | null }
): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.role === 'INSTRUCTOR') {
    if (course.instructorId !== user.id) return false;
    return !course.organizationId || Boolean(user.organizationId && user.organizationId === course.organizationId);
  }
  if (isAdminRole(user.role)) {
    return isStrictTenantMatch(course.organizationId, user);
  }
  return false;
}

export async function requireUploadAuth(): Promise<
  { user: AuthSessionUser; error?: undefined } | { user?: undefined; error: NextResponse }
> {
  const user = await getCurrentUser();
  if (!user) {
    return { error: NextResponse.json({ error: 'Authentication required.' }, { status: 401 }) };
  }
  if (!AUTHORIZED_UPLOAD_ROLES.includes(user.role)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden: Only Instructors or Administrators can upload course media.' },
        { status: 403 }
      )
    };
  }
  return { user };
}

export async function verifyTargetCourseAndLesson(
  user: AuthSessionUser,
  rawCourseId?: string | null,
  rawLessonId?: string | null
): Promise<
  | { validCourseId: string | null; validLessonId: string | null; error?: undefined }
  | { validCourseId?: undefined; validLessonId?: undefined; error: NextResponse }
> {
  let validCourseId: string | null = null;
  let validLessonId: string | null = null;

  if (rawCourseId && !rawCourseId.startsWith('sec-') && !rawCourseId.startsWith('les-')) {
    const existingCourse = await prisma.course.findUnique({
      where: { id: rawCourseId },
      select: { id: true, instructorId: true, organizationId: true }
    });
    if (!existingCourse) {
      return { error: NextResponse.json({ error: 'Target course not found.' }, { status: 404 }) };
    }
    if (!canManageCourse(user, existingCourse)) {
      return {
        error: NextResponse.json(
          { error: 'Forbidden: You do not have permission to upload media for this course.' },
          { status: 403 }
        )
      };
    }
    validCourseId = existingCourse.id;
  }

  if (rawLessonId && !rawLessonId.startsWith('les-') && !rawLessonId.startsWith('sub-')) {
    const existingLesson = await prisma.lesson.findUnique({
      where: { id: rawLessonId },
      include: {
        section: {
          include: {
            course: {
              select: { id: true, instructorId: true, organizationId: true }
            }
          }
        }
      }
    });
    if (!existingLesson || !existingLesson.section?.course) {
      return { error: NextResponse.json({ error: 'Target lesson not found.' }, { status: 404 }) };
    }
    if (validCourseId && existingLesson.section.course.id !== validCourseId) {
      return {
        error: NextResponse.json(
          { error: 'Lesson does not belong to the specified course.' },
          { status: 400 }
        )
      };
    }
    if (!canManageCourse(user, existingLesson.section.course)) {
      return {
        error: NextResponse.json(
          { error: 'Forbidden: You do not have permission to attach media to this lesson.' },
          { status: 403 }
        )
      };
    }
    validLessonId = existingLesson.id;
    validCourseId = validCourseId || existingLesson.section.course.id;
  }

  return { validCourseId, validLessonId };
}

function startsWithBytes(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

/**
 * Validates actual file magic bytes / header against declared extension and blocks disguised executables or SVG/HTML XSS payloads.
 */
export function validateUploadedFileContent(
  buf: Buffer,
  ext: string,
  mimeType?: string
): { valid: boolean; error?: string } {
  const normalizedExt = ext.toLowerCase();
  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const disallowedMimes = new Set([
    'image/svg+xml',
    'text/html',
    'application/xhtml+xml',
    'application/javascript',
    'text/javascript',
    'application/x-msdownload',
    'application/x-sh',
    'application/x-csh'
  ]);
  if (DISALLOWED_UPLOAD_EXTENSIONS.has(normalizedExt) || (normalizedMime && disallowedMimes.has(normalizedMime))) {
    return { valid: false, error: 'Disallowed or unsafe file type (executables, HTML, and SVG are blocked).' };
  }

  // Enforce declared MIME consistency with validated extension (when non-generic MIME is supplied)
  if (normalizedMime && normalizedMime !== 'application/octet-stream') {
    const videoExts = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.3gp', '.avi', '.ogg', '.wmv', '.flv', '.ts', '.m3u8']);
    const audioExts = new Set(['.mp3', '.wav', '.aac', '.m4a']);
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico']);

    if (videoExts.has(normalizedExt)) {
      const ok =
        normalizedMime.startsWith('video/') ||
        (normalizedExt === '.m3u8' && (normalizedMime === 'application/vnd.apple.mpegurl' || normalizedMime === 'application/x-mpegurl')) ||
        (normalizedExt === '.ogg' && (normalizedMime === 'audio/ogg' || normalizedMime === 'application/ogg'));
      if (!ok) {
        return { valid: false, error: `Declared MIME type (${normalizedMime}) does not match ${normalizedExt} video format.` };
      }
    } else if (audioExts.has(normalizedExt)) {
      const ok = normalizedMime.startsWith('audio/') || (normalizedExt === '.m4a' && normalizedMime === 'video/mp4');
      if (!ok) {
        return { valid: false, error: `Declared MIME type (${normalizedMime}) does not match ${normalizedExt} audio format.` };
      }
    } else if (imageExts.has(normalizedExt)) {
      if (!normalizedMime.startsWith('image/')) {
        return { valid: false, error: `Declared MIME type (${normalizedMime}) does not match ${normalizedExt} image format.` };
      }
    } else if (normalizedExt === '.pdf') {
      if (normalizedMime !== 'application/pdf') {
        return { valid: false, error: `Declared MIME type (${normalizedMime}) does not match .pdf document format.` };
      }
    } else if (normalizedMime.startsWith('video/') || normalizedMime.startsWith('audio/') || normalizedMime.startsWith('image/')) {
      return { valid: false, error: `Declared media MIME type (${normalizedMime}) does not match ${normalizedExt} document format.` };
    }
  }
  if (buf.length === 0) {
    return { valid: false, error: 'Uploaded file cannot be empty.' };
  }

  // Block PE/ELF/Shebang executables regardless of extension
  if (
    startsWithBytes(buf, [0x4d, 0x5a]) || // MZ (Windows PE)
    startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWithBytes(buf, [0x23, 0x21]) // #! script
  ) {
    return { valid: false, error: 'Executable file content is not allowed.' };
  }

  // Block disguised SVG / HTML scripts
  const headText = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').toLowerCase();
  if (headText.includes('<svg') || headText.includes('<script') || headText.includes('<!doctype html')) {
    return { valid: false, error: 'Active HTML/SVG markup content is not permitted.' };
  }

  // Validate every accepted extension by magic bytes / structure
  if (['.mp4', '.mov', '.m4v', '.3gp', '.m4a'].includes(normalizedExt)) {
    const hasFtyp = buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
    const hasMoov = buf.length >= 8 && ['moov', 'mdat', 'wide', 'free'].includes(buf.subarray(4, 8).toString('ascii'));
    if (!hasFtyp && !hasMoov) {
      return { valid: false, error: `File content does not match ${normalizedExt} container signature.` };
    }
  } else if (normalizedExt === '.webm' || normalizedExt === '.mkv') {
    if (!startsWithBytes(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
      return { valid: false, error: `File content does not match ${normalizedExt} EBML signature.` };
    }
  } else if (normalizedExt === '.ogg') {
    if (buf.subarray(0, 4).toString('ascii') !== 'OggS') {
      return { valid: false, error: 'File content does not match OGG signature.' };
    }
  } else if (normalizedExt === '.avi') {
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 11).toString('ascii') !== 'AVI') {
      return { valid: false, error: 'File content does not match AVI signature.' };
    }
  } else if (normalizedExt === '.flv') {
    if (buf.subarray(0, 3).toString('ascii') !== 'FLV') {
      return { valid: false, error: 'File content does not match FLV signature.' };
    }
  } else if (normalizedExt === '.wmv') {
    if (!startsWithBytes(buf, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) {
      return { valid: false, error: 'File content does not match WMV/ASF signature.' };
    }
  } else if (normalizedExt === '.ts') {
    if (buf[0] !== 0x47) {
      return { valid: false, error: 'File content does not match MPEG-TS sync byte.' };
    }
  } else if (normalizedExt === '.mp3') {
    const isId3 = buf.subarray(0, 3).toString('ascii') === 'ID3';
    const isMpegSync = buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
    if (!isId3 && !isMpegSync) {
      return { valid: false, error: 'File content does not match MP3 signature.' };
    }
  } else if (normalizedExt === '.wav') {
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
      return { valid: false, error: 'File content does not match WAV signature.' };
    }
  } else if (normalizedExt === '.aac') {
    const isAdts = buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0;
    const isAdif = buf.subarray(0, 4).toString('ascii') === 'ADIF';
    if (!isAdts && !isAdif) {
      return { valid: false, error: 'File content does not match AAC signature.' };
    }
  } else if (normalizedExt === '.pdf') {
    if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return { valid: false, error: 'File content does not match PDF signature.' };
    }
  } else if (normalizedExt === '.png') {
    if (!startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      return { valid: false, error: 'File content does not match PNG signature.' };
    }
  } else if (normalizedExt === '.jpg' || normalizedExt === '.jpeg') {
    if (!startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
      return { valid: false, error: 'File content does not match JPEG signature.' };
    }
  } else if (normalizedExt === '.gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr !== 'GIF87a' && hdr !== 'GIF89a') {
      return { valid: false, error: 'File content does not match GIF signature.' };
    }
  } else if (normalizedExt === '.webp') {
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
      return { valid: false, error: 'File content does not match WebP signature.' };
    }
  } else if (normalizedExt === '.bmp') {
    if (buf.subarray(0, 2).toString('ascii') !== 'BM') {
      return { valid: false, error: 'File content does not match BMP signature.' };
    }
  } else if (normalizedExt === '.ico') {
    if (!startsWithBytes(buf, [0x00, 0x00, 0x01, 0x00])) {
      return { valid: false, error: 'File content does not match ICO signature.' };
    }
  } else if (['.zip', '.docx', '.pptx', '.ppsx', '.xlsx', '.xlsm', '.dotx', '.odt', '.ott', '.ods', '.odp'].includes(normalizedExt)) {
    if (!startsWithBytes(buf, [0x50, 0x4b])) {
      return { valid: false, error: `File content does not match ${normalizedExt} archive signature.` };
    }
  } else if (['.doc', '.dot', '.ppt', '.pps', '.xls', '.wps'].includes(normalizedExt)) {
    if (!startsWithBytes(buf, [0xd0, 0xcf, 0x11, 0xe0])) {
      return { valid: false, error: `File content does not match ${normalizedExt} OLE signature.` };
    }
  } else if (normalizedExt === '.rar') {
    if (!startsWithBytes(buf, [0x52, 0x61, 0x72, 0x21])) {
      return { valid: false, error: 'File content does not match RAR signature.' };
    }
  } else if (normalizedExt === '.7z') {
    if (!startsWithBytes(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
      return { valid: false, error: 'File content does not match 7z signature.' };
    }
  } else if (normalizedExt === '.gz') {
    if (!startsWithBytes(buf, [0x1f, 0x8b])) {
      return { valid: false, error: 'File content does not match GZIP signature.' };
    }
  } else if (normalizedExt === '.tar') {
    const hasUstar = buf.length >= 262 && buf.subarray(257, 262).toString('ascii') === 'ustar';
    if (!hasUstar) {
      return { valid: false, error: 'File content does not match TAR signature.' };
    }
  } else if (normalizedExt === '.rtf') {
    if (buf.subarray(0, 5).toString('ascii') !== '{\\rtf') {
      return { valid: false, error: 'File content does not match RTF signature.' };
    }
  } else if (normalizedExt === '.json') {
    try {
      JSON.parse(buf.toString('utf8'));
    } catch {
      return { valid: false, error: 'Invalid JSON file content.' };
    }
  } else if (['.txt', '.md', '.csv', '.tsv', '.m3u8'].includes(normalizedExt)) {
    if (buf.includes(0x00)) {
      return { valid: false, error: `Binary null bytes are not allowed in ${normalizedExt} text files.` };
    }
  } else {
    return { valid: false, error: `Unsupported or unvalidated file extension: ${normalizedExt || '(none)'}.` };
  }

  return { valid: true };
}
