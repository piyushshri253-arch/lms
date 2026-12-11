import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getVerifiedCourseDataByToken } from '@/lib/course-verification';
import { VerificationCoursePlayer } from '@/components/player/VerificationCoursePlayer';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const data = await getVerifiedCourseDataByToken(token);

  if (!data) {
    return {
      title: 'Page Not Found',
      robots: { index: false, follow: false, nocache: true }
    };
  }

  return {
    title: `${data.course.title} — Morena Teach`,
    description: data.course.subtitle || data.course.description?.slice(0, 140),
    robots: {
      index: false,
      follow: false,
      nocache: true,
      googleBot: {
        index: false,
        follow: false,
        noimageindex: true
      }
    }
  };
}

export default async function StealthCourseVerificationPage({
  params
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await getVerifiedCourseDataByToken(token);

  if (!data) {
    notFound();
  }

  return (
    <VerificationCoursePlayer
      course={data.course}
      verificationToken={data.record.token}
    />
  );
}
