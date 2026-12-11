import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  createOrEnableVerificationLink,
  getVerificationRecordByCourseId,
  toggleVerificationLink,
  updateVerificationThumbnail,
  revokeVerificationLink
} from '@/lib/course-verification';

export async function POST(req: NextRequest) {
  try {
    const admin = await requireSuperAdmin();
    const body = await req.json();
    const { courseId, action = 'GENERATE', label, thumbnailUrl } = body || {};

    if (!courseId) {
      return NextResponse.json({ error: 'courseId is required.' }, { status: 400 });
    }

    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true }
    });

    if (!course) {
      return NextResponse.json({ error: 'Course not found.' }, { status: 404 });
    }

    let record: any = null;
    let message = '';

    if (action === 'GENERATE') {
      record = await createOrEnableVerificationLink(courseId, {
        regenerate: false,
        label,
        createdBy: admin.email
      });
      message = `Verification link ready for "${course.title}".`;
    } else if (action === 'REGENERATE') {
      record = await createOrEnableVerificationLink(courseId, {
        regenerate: true,
        label,
        createdBy: admin.email
      });
      message = `New verification link generated for "${course.title}". Previous link has been invalidated.`;
    } else if (action === 'ENABLE' || action === 'DISABLE') {
      const enabled = action === 'ENABLE';
      record = await toggleVerificationLink(courseId, enabled, label);
      if (!record && enabled) {
        record = await createOrEnableVerificationLink(courseId, {
          label,
          createdBy: admin.email
        });
      }
      message = enabled
        ? `Verification link enabled for "${course.title}".`
        : `Verification link disabled for "${course.title}".`;
    } else if (action === 'REVOKE') {
      await revokeVerificationLink(courseId);
      record = null;
      message = `Verification link permanently revoked for "${course.title}".`;
    } else if (action === 'UPDATE_THUMBNAIL') {
      const cleanThumb = String(thumbnailUrl || '').trim();
      if (!cleanThumb) {
        return NextResponse.json({ error: 'thumbnailUrl is required.' }, { status: 400 });
      }
      await prisma.course.update({
        where: { id: courseId },
        data: { thumbnail: cleanThumb }
      });
      record = await updateVerificationThumbnail(courseId, cleanThumb);
      if (!record) {
        record = await createOrEnableVerificationLink(courseId, {
          createdBy: admin.email
        });
        record = await updateVerificationThumbnail(courseId, cleanThumb);
      }
      message = `Thumbnail updated for "${course.title}" and its verification link.`;
    } else {
      record = await getVerificationRecordByCourseId(courseId);
      message = 'Verification link status fetched.';
    }

    await prisma.auditLog
      .create({
        data: {
          adminId: admin.id,
          adminEmail: admin.email,
          action: `VERIFICATION_LINK_${action}`,
          entity: 'Course',
          entityId: course.id,
          description: `SuperAdmin ${admin.email} performed ${action} on verification link for "${course.title}".`
        }
      })
      .catch(() => {});

    return NextResponse.json({
      success: true,
      message,
      verificationLink: record
        ? {
            token: record.token,
            enabled: record.enabled,
            label: record.label,
            thumbnailUrl: record.thumbnailUrl,
            path: `/v/${record.token}`,
            updatedAt: record.updatedAt
          }
        : null
    });
  } catch (err: any) {
    const status = err.message?.includes('Authentication') || err.message?.includes('Super Admin') ? 403 : 500;
    return NextResponse.json({ error: err.message || 'Failed to manage verification link.' }, { status });
  }
}
