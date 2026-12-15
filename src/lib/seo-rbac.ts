import { AuthSessionUser, isAdminRole } from '@/lib/auth';

export const SEO_ROLES = ['SEO_SPECIALIST', 'SEO_MANAGER', 'SEO'];
export const SEO_MANAGER_ALLOWED_ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'LMS_ADMIN',
  'SALES_ADMIN',
  'SEO_MANAGER'
];

export function hasSeoReadAccess(user: AuthSessionUser): boolean {
  return isAdminRole(user.role) || SEO_ROLES.includes(user.role);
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
