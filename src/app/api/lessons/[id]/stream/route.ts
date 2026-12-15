import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import { getCurrentUser, getReviewerCurrentUser, isAdminRole } from '@/lib/auth';
import { isStrictTenantMatch } from '@/lib/upload-security';

function extractMediaBasename(rawUrl?: string | null): string | undefined {
  if (!rawUrl) return undefined;
  const clean = rawUrl.split('?')[0].split('#')[0].trim();
  if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return undefined;
  const base = path.basename(clean);
  return base || undefined;
}
import { prisma } from '@/lib/prisma';
import {
  getCourseSecurityPolicy,
  createSignedMediaToken,
  buildStudentSignedMediaUrl
} from '@/lib/content-security';
import { getVerificationRecordByToken } from '@/lib/course-verification';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: lessonId } = await params;
    if (
      !lessonId ||
      lessonId === 'placeholder' ||
      lessonId.startsWith('placeholder') ||
      lessonId.length < 5
    ) {
      return NextResponse.json({ allowed: false, error: 'No lesson specified' }, { status: 400 });
    }

    const user = (await getReviewerCurrentUser()) || (await getCurrentUser());

    // 1. Fetch Lesson with Section and Course
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        section: {
          include: {
            course: {
              select: {
                id: true,
                title: true,
                slug: true,
                price: true,
                status: true,
                instructorId: true,
                organizationId: true,
                reviewedById: true,
                accessType: true,
                accessDays: true
              }
            }
          }
        }
      }
    });

    if (!lesson) {
      return NextResponse.json({ error: 'Lesson not found.' }, { status: 404 });
    }

    const course = lesson.section.course;
    const policy = await getCourseSecurityPolicy(course.id);

    // 1.5 Check Authorized Stealth Course Verification Token (?vt=...)
    const verificationTokenParam = req.nextUrl.searchParams.get('vt')?.trim();
    if (verificationTokenParam) {
      const verifyRecord = await getVerificationRecordByToken(verificationTokenParam);
      if (verifyRecord && verifyRecord.enabled && verifyRecord.courseId === course.id) {
        const signedVideoToken = createSignedMediaToken({
          userId: `verify-${verifyRecord.token.slice(0, 8)}`,
          userEmail: 'verifier@morena.lms',
          userName: 'Authorized Reviewer',
          courseId: course.id,
          lessonId: lesson.id,
          resourceType: 'VIDEO',
          fileName: extractMediaBasename(lesson.videoUrl),
          allowDownload: false,
          ttlMinutes: policy.signedUrlExpiryMinutes
        });

        const signedPdfToken = createSignedMediaToken({
          userId: `verify-${verifyRecord.token.slice(0, 8)}`,
          userEmail: 'verifier@morena.lms',
          userName: 'Authorized Reviewer',
          courseId: course.id,
          lessonId: lesson.id,
          resourceType: 'PDF',
          fileName: extractMediaBasename((lesson as any).pdfUrl),
          allowDownload: false,
          ttlMinutes: policy.signedUrlExpiryMinutes
        });

        const cleanVideoUrl = lesson.videoUrl || null;
        return NextResponse.json({
          allowed: true,
          isFree: false,
          isVerificationAccess: true,
          videoUrl: policy.signedUrlEnabled
            ? buildStudentSignedMediaUrl(
                cleanVideoUrl,
                signedVideoToken.token,
                signedVideoToken.expiresAt,
                false,
                'VIDEO'
              )
            : cleanVideoUrl,
          pdfUrl: policy.signedUrlEnabled
            ? buildStudentSignedMediaUrl(
                (lesson as any).pdfUrl,
                signedPdfToken.token,
                signedPdfToken.expiresAt,
                false,
                'PDF'
              )
            : (lesson as any).pdfUrl,
          fileUrl: null,
          allowDownload: false,
          lessonTitle: lesson.title,
          courseTitle: course.title,
          duration: lesson.duration,
          durationSeconds: lesson.durationSeconds,
          signedToken: signedVideoToken.token,
          expiresAt: signedVideoToken.expiresAt,
          securityPolicy: {
            ...policy,
            allowVideoDownload: false,
            allowPdfDownload: false,
            allowResourceDownload: false
          },
          watermark: {
            enabled: policy.dynamicWatermarkEnabled,
            text: `Authorized Course Verification • ${course.title}`
          }
        });
      }
    }

    // Determine preview & governance rights strictly server-side from authenticated identity
    const courseOrgId = (course as any).organizationId as string | null;
    const isAuthorizedAdmin = Boolean(
      user &&
        isAdminRole(user.role) &&
        isStrictTenantMatch(courseOrgId, user)
    );
    const isAuthorizedReviewer = Boolean(
      user &&
        (user.role === 'REVIEWER' || user.role === 'AUDITOR') &&
        (courseOrgId ? isStrictTenantMatch(courseOrgId, user) : (course as any).reviewedById === user.id) &&
        (!(course as any).reviewedById ||
          (course as any).reviewedById === user.id ||
          course.status === 'IN_REVIEW' ||
          course.status === 'PENDING_REVIEW')
    );
    const isCourseOwner = Boolean(
      user &&
        user.id === course.instructorId &&
        (!courseOrgId || isStrictTenantMatch(courseOrgId, user))
    );
    const isAuthorizedPreviewer = isAuthorizedAdmin || isAuthorizedReviewer || isCourseOwner;

    // 2. Free preview lessons (only on published courses) OR server-verified authorized previewers
    if ((lesson.isFree && course.status === 'PUBLISHED') || isAuthorizedPreviewer) {
      const actorId = user?.id || 'free-preview-visitor';
      const actorName = user?.name || 'Preview Visitor';
      const actorEmail = user?.email || 'preview@morena.lms';

      const signedVideoToken = createSignedMediaToken({
        userId: actorId,
        userEmail: actorEmail,
        userName: actorName,
        courseId: course.id,
        lessonId: lesson.id,
        resourceType: 'VIDEO',
        fileName: extractMediaBasename(lesson.videoUrl),
        allowDownload: policy.allowVideoDownload && Boolean((lesson as any).allowDownload),
        ttlMinutes: policy.signedUrlExpiryMinutes
      });

      const signedPdfToken = createSignedMediaToken({
        userId: actorId,
        userEmail: actorEmail,
        userName: actorName,
        courseId: course.id,
        lessonId: lesson.id,
        resourceType: 'PDF',
        fileName: extractMediaBasename((lesson as any).pdfUrl),
        allowDownload: policy.allowPdfDownload && Boolean((lesson as any).allowDownload),
        ttlMinutes: policy.signedUrlExpiryMinutes
      });

      const cleanVideoUrl = lesson.videoUrl || null;
      return NextResponse.json({
        allowed: true,
        isFree: Boolean(lesson.isFree),
        isPreview: isAuthorizedPreviewer,
        videoUrl: policy.signedUrlEnabled
          ? buildStudentSignedMediaUrl(
              cleanVideoUrl,
              signedVideoToken.token,
              signedVideoToken.expiresAt,
              policy.allowVideoDownload,
              'VIDEO'
            )
          : cleanVideoUrl,
        pdfUrl: policy.signedUrlEnabled
          ? buildStudentSignedMediaUrl(
              (lesson as any).pdfUrl,
              signedPdfToken.token,
              signedPdfToken.expiresAt,
              policy.allowPdfDownload,
              'PDF'
            )
          : (lesson as any).pdfUrl,
        fileUrl:
          policy.allowResourceDownload && (lesson as any).allowDownload
            ? (lesson as any).fileUrl
            : null,
        allowDownload: Boolean(policy.allowResourceDownload && (lesson as any).allowDownload),
        lessonTitle: lesson.title,
        courseTitle: course.title,
        duration: lesson.duration,
        durationSeconds: lesson.durationSeconds,
        signedToken: signedVideoToken.token,
        expiresAt: signedVideoToken.expiresAt,
        securityPolicy: policy,
        watermark: {
          enabled: policy.dynamicWatermarkEnabled,
          text: `${actorName} • ${actorEmail} • ${isAuthorizedPreviewer ? 'Quality Audit' : 'Preview'}`
        }
      });
    }

    // 3. Paid Lesson Access Control
    if (!user) {
      return NextResponse.json(
        {
          allowed: false,
          locked: true,
          error: 'Authentication required. Please sign in to access encrypted course streams.'
        },
        { status: 401 }
      );
    }

    const isPrivileged = isAuthorizedPreviewer;

    if (!isPrivileged) {
      // Check Student Active Enrollment or Entitlement
      const [enrollment, entitlement] = await Promise.all([
        prisma.enrollment.findUnique({
          where: {
            userId_courseId: {
              userId: user.id,
              courseId: course.id
            }
          }
        }),
        prisma.entitlement.findFirst({
          where: {
            userId: user.id,
            courseId: course.id,
            status: 'ACTIVE'
          }
        })
      ]);

      const hasActiveAccess =
        (!!enrollment && enrollment.status === 'ACTIVE') ||
        (!!entitlement && (!entitlement.expiresAt || new Date() < new Date(entitlement.expiresAt)));

      if (!hasActiveAccess) {
        return NextResponse.json(
          {
            allowed: false,
            locked: true,
            error: 'Active course enrollment required to unlock this protected lecture.',
            courseSlug: course.slug
          },
          { status: 403 }
        );
      }

      // Check LIMITED_DAYS course access expiration
      if (course.accessType === 'LIMITED_DAYS' && course.accessDays && enrollment) {
        const expiryDate = new Date(enrollment.enrolledAt);
        expiryDate.setDate(expiryDate.getDate() + Number(course.accessDays));
        if (new Date() > expiryDate) {
          return NextResponse.json(
            {
              allowed: false,
              locked: true,
              expired: true,
              error: `Your ${course.accessDays}-day enrollment access window for this course expired on ${expiryDate.toLocaleDateString()}. Please renew enrollment to continue.`,
              courseSlug: course.slug
            },
            { status: 403 }
          );
        }
      }
    }

    // Generate student-specific signed tokens
    const allowVideoDl = Boolean(policy.allowVideoDownload && (lesson as any).allowDownload);
    const allowPdfDl = Boolean(policy.allowPdfDownload && (lesson as any).allowDownload);
    const allowResourceDl = Boolean(policy.allowResourceDownload && (lesson as any).allowDownload);

    const signedVideo = createSignedMediaToken({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      courseId: course.id,
      lessonId: lesson.id,
      resourceType: 'VIDEO',
      fileName: extractMediaBasename(lesson.videoUrl),
      allowDownload: allowVideoDl,
      ttlMinutes: policy.signedUrlExpiryMinutes
    });

    const signedPdf = createSignedMediaToken({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      courseId: course.id,
      lessonId: lesson.id,
      resourceType: 'PDF',
      fileName: extractMediaBasename((lesson as any).pdfUrl),
      allowDownload: allowPdfDl,
      ttlMinutes: policy.signedUrlExpiryMinutes
    });

    const cleanVideoUrl = lesson.videoUrl || null;

    return NextResponse.json({
      allowed: true,
      isFree: false,
      videoUrl: policy.signedUrlEnabled
        ? buildStudentSignedMediaUrl(
            cleanVideoUrl,
            signedVideo.token,
            signedVideo.expiresAt,
            allowVideoDl,
            'VIDEO'
          )
        : cleanVideoUrl,
      pdfUrl: policy.signedUrlEnabled
        ? buildStudentSignedMediaUrl(
            (lesson as any).pdfUrl,
            signedPdf.token,
            signedPdf.expiresAt,
            allowPdfDl,
            'PDF'
          )
        : (lesson as any).pdfUrl,
      fileUrl: allowResourceDl ? (lesson as any).fileUrl : null,
      allowDownload: allowResourceDl,
      lessonTitle: lesson.title,
      courseTitle: course.title,
      duration: lesson.duration,
      durationSeconds: lesson.durationSeconds,
      accessGrantedBy: isPrivileged ? `${user.role}_PRIVILEGE` : 'VERIFIED_ENROLLMENT',
      signedToken: signedVideo.token,
      expiresAt: signedVideo.expiresAt,
      securityPolicy: policy,
      watermark: {
        enabled: policy.dynamicWatermarkEnabled,
        text: `${user.name} • ${user.email} • UID:${user.id.slice(0, 8)}`
      }
    });
  } catch (error) {
    console.error('Stream verification error:', error);
    return NextResponse.json(
      { error: 'Internal Server Error verifying stream access' },
      { status: 500 }
    );
  }
}
