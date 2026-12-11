import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getVerifiedCourseDataByToken } from '@/lib/course-verification';
import { VerificationCoursePlayer } from '@/components/player/VerificationCoursePlayer';

export const dynamic = 'force-dynamic';

function resolveAbsoluteImageUrl(rawThumb: string | null | undefined, baseOrigin: string): string | undefined {
  if (!rawThumb || !rawThumb.trim()) return undefined;
  const trimmed = rawThumb.trim();
  // Social/link unfurlers ignore inline base64 data URIs
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return undefined;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  const path = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${baseOrigin}${path}`;
}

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

  const hdrs = await headers();
  const host = hdrs.get('x-forwarded-host') || hdrs.get('host') || 'lms-ipvw.vercel.app';
  const proto = hdrs.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');
  const origin = `${proto}://${host}`;

  const courseDesc =
    data.course.subtitle ||
    data.course.description?.slice(0, 160) ||
    'Verified Course Curriculum & Video Lectures on Morena Teach';
  const ogImageUrl = resolveAbsoluteImageUrl(data.course.thumbnail, origin);

  return {
    title: `${data.course.title} — Morena Teach`,
    description: courseDesc,
    openGraph: {
      title: data.course.title,
      description: courseDesc,
      type: 'website',
      ...(ogImageUrl
        ? {
            images: [
              {
                url: ogImageUrl,
                width: 1200,
                height: 630,
                alt: data.course.title
              }
            ]
          }
        : {})
    },
    twitter: {
      card: 'summary_large_image',
      title: data.course.title,
      description: courseDesc,
      ...(ogImageUrl ? { images: [ogImageUrl] } : {})
    },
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
