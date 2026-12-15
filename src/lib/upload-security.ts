import { NextResponse } from 'next/server';
import { AuthSessionUser, getCurrentUser, isAdminRole, validateTenantOwnership } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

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

export function canManageCourse(
  user: AuthSessionUser,
  course: { instructorId: string; organizationId: string | null }
): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (!validateTenantOwnership(course.organizationId, user)) return false;
  if (isAdminRole(user.role)) return true;
  if (user.role === 'INSTRUCTOR') {
    return course.instructorId === user.id;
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
  if (DISALLOWED_UPLOAD_EXTENSIONS.has(normalizedExt) || mimeType === 'image/svg+xml') {
    return { valid: false, error: 'Disallowed or unsafe file type (executables, HTML, and SVG are blocked).' };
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

  // Block disguised SVG / HTML scripts in non-text uploads
  const headText = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').toLowerCase();
  if (headText.includes('<svg') || headText.includes('<script') || headText.includes('<!doctype html')) {
    return { valid: false, error: 'Active HTML/SVG markup content is not permitted.' };
  }

  // Strict magic-byte checks for common media & document types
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
  } else if (['.zip', '.docx', '.pptx', '.xlsx', '.xlsm', '.odt', '.ods', '.odp'].includes(normalizedExt)) {
    if (!startsWithBytes(buf, [0x50, 0x4b])) {
      return { valid: false, error: `File content does not match ${normalizedExt} archive signature.` };
    }
  }

  return { valid: true };
}
