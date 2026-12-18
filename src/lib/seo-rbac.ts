import { NextResponse } from 'next/server';
import { AuthSessionUser, getCurrentUser, isAdminRole } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const SEO_ROLES = ['SEO_SPECIALIST', 'SEO_MANAGER', 'SEO'];
export const SEO_MANAGER_ALLOWED_ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'LMS_ADMIN',
  'SALES_ADMIN',
  'SEO_MANAGER'
];

export function hasSeoReadAccess(user: AuthSessionUser): boolean {
  if (user.role === 'SUPER_ADMIN' || SEO_ROLES.includes(user.role)) {
    return true;
  }
  if (isAdminRole(user.role)) {
    return Boolean(
      user.permissions?.includes('ALL') ||
        user.permissions?.includes('seo.view') ||
        user.permissions?.includes('seo.manage') ||
        user.permissions?.includes('admin.manage')
    );
  }
  return false;
}

export function hasSeoManagerAccess(user: AuthSessionUser): boolean {
  if (user.role === 'SUPER_ADMIN' || user.role === 'SEO_MANAGER') {
    return true;
  }
  if (isAdminRole(user.role)) {
    return Boolean(
      user.permissions?.includes('ALL') ||
        user.permissions?.includes('seo.manage') ||
        user.permissions?.includes('admin.manage')
    );
  }
  return false;
}

export async function requireSeoRead(): Promise<
  { actor: AuthSessionUser; error?: undefined } | { actor?: undefined; error: NextResponse }
> {
  const actor = await getCurrentUser();
  if (!actor) {
    return { error: NextResponse.json({ error: 'Authentication required.' }, { status: 401 }) };
  }
  if (!hasSeoReadAccess(actor)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden: SEO Portal read permission required.' },
        { status: 403 }
      )
    };
  }
  return { actor };
}

export async function requireSeoManage(): Promise<
  { actor: AuthSessionUser; error?: undefined } | { actor?: undefined; error: NextResponse }
> {
  const actor = await getCurrentUser();
  if (!actor) {
    return { error: NextResponse.json({ error: 'Authentication required.' }, { status: 401 }) };
  }
  if (!hasSeoManagerAccess(actor)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden: SEO Manager or authorized SEO Administrator permission required.' },
        { status: 403 }
      )
    };
  }
  return { actor };
}

export function hasIntegrationManageAccess(user: AuthSessionUser): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (isAdminRole(user.role)) {
    return Boolean(
      user.permissions?.includes('ALL') ||
        user.permissions?.includes('integrations.manage') ||
        user.permissions?.includes('admin.manage')
    );
  }
  return false;
}

export async function requireIntegrationManage(): Promise<
  { actor: AuthSessionUser; error?: undefined } | { actor?: undefined; error: NextResponse }
> {
  const actor = await getCurrentUser();
  if (!actor) {
    return { error: NextResponse.json({ error: 'Authentication required.' }, { status: 401 }) };
  }
  if (!hasIntegrationManageAccess(actor)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden: Super Admin or authorized Integration Administrator permission required.' },
        { status: 403 }
      )
    };
  }
  return { actor };
}

export function canManageTargetSpecialist(actor: AuthSessionUser, targetRole: string): boolean {
  // Never allow modifying Super Admins or unrelated non-SEO platform users through this endpoint
  if (targetRole === 'SUPER_ADMIN' || !SEO_ROLES.includes(targetRole)) {
    return false;
  }
  if (actor.role === 'SUPER_ADMIN') return true;
  if (isAdminRole(actor.role)) {
    return hasSeoManagerAccess(actor);
  }
  if (actor.role === 'SEO_MANAGER') {
    return targetRole === 'SEO_SPECIALIST' || targetRole === 'SEO';
  }
  return false;
}

export async function isSpecialistAssignedToCourse(
  actor: AuthSessionUser,
  courseId: string
): Promise<boolean> {
  if (hasSeoManagerAccess(actor)) return true;
  if (!courseId) return false;

  // 1. Check course-level SEO workflow assignment
  try {
    const wfRow = await prisma.platformSetting.findUnique({
      where: { key: `seo_workflow_${courseId}` }
    });
    if (wfRow?.value) {
      const wf = JSON.parse(wfRow.value);
      const assigned = wf?.assignment;
      if (
        assigned &&
        (assigned.specialistId === actor.id || assigned.specialistEmail === actor.email)
      ) {
        return true;
      }
    }
  } catch {}

  // 2. Check SEO team assignments list
  try {
    const assignRow = await prisma.platformSetting.findUnique({
      where: { key: 'seo_team_assignments' }
    });
    if (assignRow?.value) {
      const list = JSON.parse(assignRow.value);
      if (
        Array.isArray(list) &&
        list.some(
          (a: { courseId?: string; specialistId?: string; specialistEmail?: string }) =>
            a.courseId === courseId &&
            (a.specialistId === actor.id || a.specialistEmail === actor.email)
        )
      ) {
        return true;
      }
    }
  } catch {}

  return false;
}

/**
 * Returns all courseIds assigned to the given SEO specialist (via workflow or team assignments).
 */
export async function getAssignedCourseIds(actor: AuthSessionUser): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const [wfRows, assignRow] = await Promise.all([
      prisma.platformSetting.findMany({
        where: { key: { startsWith: 'seo_workflow_' } }
      }),
      prisma.platformSetting.findUnique({
        where: { key: 'seo_team_assignments' }
      })
    ]);

    for (const row of wfRows) {
      try {
        const wf = JSON.parse(row.value);
        const assigned = wf?.assignment;
        if (
          assigned &&
          (assigned.specialistId === actor.id || assigned.specialistEmail === actor.email)
        ) {
          ids.add(row.key.replace('seo_workflow_', ''));
        }
      } catch {}
    }

    if (assignRow?.value) {
      try {
        const list = JSON.parse(assignRow.value);
        if (Array.isArray(list)) {
          for (const a of list) {
            if (
              a?.courseId &&
              (a.specialistId === actor.id || a.specialistEmail === actor.email)
            ) {
              ids.add(String(a.courseId));
            }
          }
        }
      } catch {}
    }
  } catch {}
  return Array.from(ids);
}
