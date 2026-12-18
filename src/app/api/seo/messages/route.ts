import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSeoRead, isSpecialistAssignedToCourse } from '@/lib/seo-rbac';
import { getCourseSeoMessages, sendCourseSeoMessage } from '@/lib/seo-workflow';

export async function GET(req: NextRequest) {
  try {
    const auth = await requireSeoRead();
    if (auth.error) return auth.error;
    const actor = auth.actor;

    const { searchParams } = new URL(req.url);
    const courseId = searchParams.get('courseId');

    if (!courseId) {
      return NextResponse.json({ error: 'courseId is required' }, { status: 400 });
    }

    const canAccess = await isSpecialistAssignedToCourse(actor, courseId);
    if (!canAccess) {
      return NextResponse.json(
        { error: 'Forbidden: You can only view messages for courses assigned to you.' },
        { status: 403 }
      );
    }

    const messages = await getCourseSeoMessages(courseId);
    return NextResponse.json({ messages });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireSeoRead();
    if (auth.error) return auth.error;
    const actor = auth.actor;

    const body = await req.json();
    const { courseId, recipientId, recipientName, message } = body;

    if (!courseId || !message || !message.trim()) {
      return NextResponse.json(
        { error: 'courseId and non-empty message are required' },
        { status: 400 }
      );
    }

    const course = await prisma.course.findUnique({
      where: { id: courseId },
      include: { instructor: true }
    });

    if (!course) {
      return NextResponse.json({ error: 'Course not found' }, { status: 404 });
    }

    const canPost = await isSpecialistAssignedToCourse(actor, courseId);
    if (!canPost) {
      return NextResponse.json(
        { error: 'Forbidden: You can only send messages for courses assigned to you.' },
        { status: 403 }
      );
    }

    const sender = {
      id: actor.id,
      name: actor.name,
      role: actor.role
    };

    const targetRecipientId = recipientId || course.instructorId || '';
    const targetRecipientName = recipientName || course.instructor?.name || 'Instructor';

    const newMsg = await sendCourseSeoMessage(
      courseId,
      {
        senderId: sender.id,
        senderName: sender.name,
        senderRole: sender.role,
        senderAvatar: (sender as any).avatar,
        recipientId: targetRecipientId,
        recipientName: targetRecipientName,
        message: message.trim()
      },
      course.title,
      course.organizationId
    );

    return NextResponse.json({
      success: true,
      message: newMsg
    });
  } catch (err: any) {
    console.error('[SEO Messages Error]:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
