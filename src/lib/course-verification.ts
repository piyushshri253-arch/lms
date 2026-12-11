import crypto from 'crypto';
import { prisma } from '@/lib/prisma';

const COURSE_KEY_PREFIX = 'course_verify_by_course_';
const TOKEN_KEY_PREFIX = 'course_verify_by_token_';

export interface CourseVerificationRecord {
  courseId: string;
  token: string;
  enabled: boolean;
  label?: string;
  thumbnailUrl?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export function generateVerificationToken(): string {
  // 32-char opaque hex token (128 bits entropy, zero relation to courseId/slug)
  return crypto.randomBytes(16).toString('hex');
}

export function isValidTokenFormat(token: string): boolean {
  return /^[a-f0-9]{24,64}$/i.test(token.trim());
}

export async function getVerificationRecordByCourseId(
  courseId: string
): Promise<CourseVerificationRecord | null> {
  if (!courseId) return null;
  try {
    const row = await prisma.platformSetting.findUnique({
      where: { key: `${COURSE_KEY_PREFIX}${courseId}` }
    });
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as CourseVerificationRecord;
    return parsed?.token ? parsed : null;
  } catch {
    return null;
  }
}

export async function getVerificationRecordsByCourseIds(
  courseIds: string[]
): Promise<Map<string, CourseVerificationRecord>> {
  const result = new Map<string, CourseVerificationRecord>();
  if (!courseIds.length) return result;

  try {
    const rows = await prisma.platformSetting.findMany({
      where: {
        key: { in: courseIds.map((id) => `${COURSE_KEY_PREFIX}${id}`) }
      }
    });
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value) as CourseVerificationRecord;
        if (parsed?.courseId && parsed?.token) {
          result.set(parsed.courseId, parsed);
        }
      } catch {}
    }
  } catch {}
  return result;
}

export async function getVerificationRecordByToken(
  token: string
): Promise<CourseVerificationRecord | null> {
  const clean = (token || '').trim().toLowerCase();
  if (!isValidTokenFormat(clean)) return null;

  try {
    const row = await prisma.platformSetting.findUnique({
      where: { key: `${TOKEN_KEY_PREFIX}${clean}` }
    });
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as CourseVerificationRecord;
    if (!parsed?.enabled || !parsed?.courseId) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function persistRecord(record: CourseVerificationRecord): Promise<void> {
  const json = JSON.stringify(record);
  await prisma.$transaction([
    prisma.platformSetting.upsert({
      where: { key: `${COURSE_KEY_PREFIX}${record.courseId}` },
      update: { value: json },
      create: { key: `${COURSE_KEY_PREFIX}${record.courseId}`, value: json }
    }),
    prisma.platformSetting.upsert({
      where: { key: `${TOKEN_KEY_PREFIX}${record.token}` },
      update: { value: json },
      create: { key: `${TOKEN_KEY_PREFIX}${record.token}`, value: json }
    })
  ]);
}

export async function createOrEnableVerificationLink(
  courseId: string,
  options?: { regenerate?: boolean; label?: string; createdBy?: string }
): Promise<CourseVerificationRecord> {
  const existing = await getVerificationRecordByCourseId(courseId);
  const now = new Date().toISOString();

  if (existing && !options?.regenerate) {
    const updated: CourseVerificationRecord = {
      ...existing,
      enabled: true,
      label: options?.label !== undefined ? options.label : existing.label,
      updatedAt: now
    };
    await persistRecord(updated);
    return updated;
  }

  // Delete old token lookup if regenerating
  if (existing?.token) {
    await prisma.platformSetting
      .deleteMany({ where: { key: `${TOKEN_KEY_PREFIX}${existing.token}` } })
      .catch(() => {});
  }

  const newRecord: CourseVerificationRecord = {
    courseId,
    token: generateVerificationToken(),
    enabled: true,
    label: options?.label ?? existing?.label ?? 'Skill India Verification Link',
    createdBy: options?.createdBy ?? existing?.createdBy,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  await persistRecord(newRecord);
  return newRecord;
}

export async function toggleVerificationLink(
  courseId: string,
  enabled: boolean,
  label?: string
): Promise<CourseVerificationRecord | null> {
  const existing = await getVerificationRecordByCourseId(courseId);
  if (!existing) return null;

  const updated: CourseVerificationRecord = {
    ...existing,
    enabled,
    label: label !== undefined ? label : existing.label,
    updatedAt: new Date().toISOString()
  };
  await persistRecord(updated);
  return updated;
}

export async function updateVerificationThumbnail(
  courseId: string,
  thumbnailUrl: string
): Promise<CourseVerificationRecord | null> {
  const existing = await getVerificationRecordByCourseId(courseId);
  if (!existing) return null;

  const updated: CourseVerificationRecord = {
    ...existing,
    thumbnailUrl: thumbnailUrl.trim() || undefined,
    updatedAt: new Date().toISOString()
  };
  await persistRecord(updated);
  return updated;
}

export async function revokeVerificationLink(courseId: string): Promise<void> {
  const existing = await getVerificationRecordByCourseId(courseId);
  const keysToDelete = [`${COURSE_KEY_PREFIX}${courseId}`];
  if (existing?.token) {
    keysToDelete.push(`${TOKEN_KEY_PREFIX}${existing.token}`);
  }
  await prisma.platformSetting.deleteMany({
    where: { key: { in: keysToDelete } }
  });
}

export async function getVerifiedCourseDataByToken(token: string) {
  const record = await getVerificationRecordByToken(token);
  if (!record || !record.enabled) return null;

  const course = await prisma.course.findUnique({
    where: { id: record.courseId },
    include: {
      category: true,
      instructor: {
        select: {
          id: true,
          name: true,
          avatar: true,
          bio: true
        }
      },
      sections: {
        orderBy: { order: 'asc' },
        include: {
          lessons: {
            orderBy: { order: 'asc' },
            include: {
              quiz: {
                include: { questions: true }
              }
            }
          }
        }
      },
      _count: {
        select: {
          enrollments: true,
          reviews: true
        }
      }
    }
  });

  if (!course) return null;

  let whatYouWillLearn: string[] = [];
  let requirements: string[] = [];
  let targetAudience: string[] = [];
  try { whatYouWillLearn = JSON.parse(course.whatYouWillLearn || '[]'); } catch {}
  try { requirements = JSON.parse((course as any).requirements || '[]'); } catch {}
  try { targetAudience = JSON.parse((course as any).targetAudience || '[]'); } catch {}

  const formattedCourse = {
    id: course.id,
    slug: course.slug,
    title: course.title,
    subtitle: course.shortDescription || '',
    description: course.description,
    price: course.price,
    currency: (course as any).currency || 'INR',
    category: course.category?.name || 'General',
    level: course.level,
    thumbnail:
      record.thumbnailUrl?.trim() ||
      (course.thumbnail && course.thumbnail.trim() ? course.thumbnail.trim() : null),
    durationHours: course.durationHours,
    language: course.language,
    whatYouWillLearn: Array.isArray(whatYouWillLearn) ? whatYouWillLearn : [],
    requirements: Array.isArray(requirements) ? requirements : [],
    targetAudience: Array.isArray(targetAudience) ? targetAudience : [],
    instructor: {
      id: course.instructor.id,
      name: course.instructor.name,
      title: course.instructor.bio || 'Lead Instructor & Curriculum Specialist',
      bio: course.instructor.bio || '',
      avatar: course.instructor.avatar && course.instructor.avatar.trim() ? course.instructor.avatar.trim() : null
    },
    sections: course.sections.map((sec, secIdx) => ({
      id: sec.id,
      title: sec.title,
      description: sec.description || '',
      order: sec.order,
      moduleNumber: secIdx + 1,
      lessons: sec.lessons.map((les) => {
        const rawVideo = les.videoUrl && !les.videoUrl.startsWith('blob:') ? les.videoUrl : null;
        let effectiveType = (les as any).type || 'VIDEO';

        let parsedQuizData: any = (les as any).quizData || null;
        if (!parsedQuizData && (les as any).quiz?.questions?.length) {
          parsedQuizData = {
            passingScore: (les as any).quiz.passingScore || 70,
            attemptLimit: 0,
            questions: (les as any).quiz.questions.map((q: any) => {
              let opts: string[] = [];
              try { opts = JSON.parse(q.options || '[]'); } catch {}
              return {
                id: q.id,
                question: q.question,
                options: opts,
                correctIndex: q.correctIndex ?? 0,
                explanation: q.explanation || '',
                points: q.points || 1
              };
            })
          };
        }

        if (effectiveType === 'VIDEO' && !rawVideo) {
          if (parsedQuizData) {
            try {
              const q = typeof parsedQuizData === 'string' ? JSON.parse(parsedQuizData) : parsedQuizData;
              if (Array.isArray(q?.questions) && q.questions.length > 0) effectiveType = 'QUIZ';
            } catch {}
          }
          if (effectiveType === 'VIDEO' && (les as any).content && (les as any).content.trim().length > 0) {
            effectiveType = 'TEXT';
          } else if (effectiveType === 'VIDEO' && (les as any).pdfUrl) {
            effectiveType = 'PDF';
          }
        }

        const resourcesList = (() => {
          try {
            const parsed = JSON.parse((les as any).resources || '[]');
            return Array.isArray(parsed?.resourcesList) ? parsed.resourcesList : undefined;
          } catch {
            return undefined;
          }
        })();

        return {
          id: les.id,
          title: les.title,
          description: les.description || '',
          duration: les.duration,
          durationSeconds: les.durationSeconds,
          type: effectiveType,
          content: (les as any).content || null,
          videoUrl: rawVideo,
          pdfUrl: (les as any).pdfUrl || null,
          fileUrl: (les as any).fileUrl || null,
          allowDownload: false,
          isFree: true,
          isFinalAssignment: Boolean((les as any).isFinalAssignment),
          quizData: parsedQuizData,
          resourcesList,
          locked: false,
          versionLocked: false
        };
      })
    }))
  };

  return {
    record,
    course: formattedCourse
  };
}
