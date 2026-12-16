import { NextResponse } from 'next/server';
import { AuthSessionUser, getCurrentUser, isAdminRole } from '@/lib/auth';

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
