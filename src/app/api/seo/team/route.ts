import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword, verifyPassword, getCurrentUser, isAdminRole, AuthSessionUser } from '@/lib/auth';

const SETTING_ASSIGNMENTS_KEY = 'seo_team_assignments';
const SEO_ROLES = ['SEO_SPECIALIST', 'SEO_MANAGER', 'SEO'];
const SEO_MANAGER_ALLOWED_ROLES = ['SUPER_ADMIN', 'ADMIN', 'LMS_ADMIN', 'SALES_ADMIN', 'SEO_MANAGER'];

function hasSeoReadAccess(user: AuthSessionUser): boolean {
  return isAdminRole(user.role) || SEO_ROLES.includes(user.role);
}

function hasSeoManagerAccess(user: AuthSessionUser): boolean {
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

function canManageTargetSpecialist(actor: AuthSessionUser, targetRole: string): boolean {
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

async function recordSeoAuditLog(
  actor: AuthSessionUser,
  action: string,
  entityId: string,
  description: string,
  req: NextRequest
) {
  try {
    await prisma.auditLog.create({
      data: {
        organizationId: actor.organizationId || null,
        adminId: actor.id,
        adminEmail: actor.email,
        action,
        entity: 'User',
        entityId,
        description,
        ipAddress: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null,
        userAgent: req.headers.get('user-agent') || null
      }
    });
  } catch (err) {
    console.error('[SEO AuditLog Error]:', err);
  }
}

export async function GET(req: NextRequest) {
  try {
    const actor = await getCurrentUser();
    if (!actor) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasSeoReadAccess(actor)) {
      return NextResponse.json({ error: 'Forbidden: SEO Portal privileges required.' }, { status: 403 });
    }

    const canViewAll = hasSeoManagerAccess(actor);

    const specialists = await prisma.user.findMany({
      where: canViewAll
        ? { role: { in: SEO_ROLES } }
        : { id: actor.id, role: { in: SEO_ROLES } },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        customRole: true,
        status: true,
        avatar: true,
        createdAt: true,
        lastLoginAt: true
      },
      orderBy: { createdAt: 'asc' }
    });

    let assignments: any[] = [];
    try {
      const row = await prisma.platformSetting.findUnique({
        where: { key: SETTING_ASSIGNMENTS_KEY }
      });
      if (row?.value) {
        assignments = JSON.parse(row.value);
      }
    } catch {}

    const teamWithStats = specialists.map((member) => {
      const memberTasks = assignments.filter(
        (a) => a.specialistId === member.id || a.specialistEmail === member.email
      );
      const completed = memberTasks.filter((a) => a.status === 'COMPLETED');
      const inProgress = memberTasks.filter((a) => a.status === 'IN_PROGRESS' || a.status === 'SUBMITTED');
      const adsTasks = memberTasks.filter((a) => a.taskType === 'GOOGLE_ADS' || a.taskType === 'META_ADS');

      const avgProgress =
        memberTasks.length > 0
          ? Math.round(memberTasks.reduce((acc, curr) => acc + (curr.progress || 0), 0) / memberTasks.length)
          : 0;

      return {
        ...member,
        assignedTasksCount: memberTasks.length,
        completedTasksCount: completed.length,
        inProgressTasksCount: inProgress.length,
        runningAdsCount: adsTasks.length,
        avgProgress
      };
    });

    return NextResponse.json({ success: true, team: teamWithStats });
  } catch (err: any) {
    console.error('[SEO Team GET Error]:', err);
    return NextResponse.json({ error: err.message || 'Failed to fetch SEO team.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await getCurrentUser();
    if (!actor) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasSeoManagerAccess(actor) || !SEO_MANAGER_ALLOWED_ROLES.includes(actor.role)) {
      return NextResponse.json(
        { error: 'Forbidden: Only authorized SEO Managers or Administrators can create SEO accounts.' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { name, email, password, customRole, phone, role: submittedRole, permissions: submittedPermissions } = body;

    if (
      (submittedRole !== undefined && submittedRole !== 'SEO_SPECIALIST') ||
      submittedPermissions !== undefined
    ) {
      return NextResponse.json(
        { error: 'Forbidden: Privilege escalation or custom permission assignment is not allowed.' },
        { status: 403 }
      );
    }

    if (!name || typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }
    if (!email || typeof email !== 'string' || !email.trim()) {
      return NextResponse.json({ error: 'Email address (Login ID) is required' }, { status: 400 });
    }
    if (!password || typeof password !== 'string' || password.trim().length < 8) {
      return NextResponse.json(
        { error: 'A strong password of at least 8 characters is required.' },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();

    const existing = await prisma.user.findFirst({
      where: { email: normalizedEmail }
    });

    if (existing) {
      return NextResponse.json(
        { error: `A user with email "${normalizedEmail}" already exists. Please choose a different Login ID.` },
        { status: 409 }
      );
    }

    const hashedPassword = await hashPassword(password.trim());

    const newUser = await prisma.user.create({
      data: {
        name: name.trim(),
        email: normalizedEmail,
        password: hashedPassword,
        role: 'SEO_SPECIALIST',
        customRole: typeof customRole === 'string' && customRole.trim() ? customRole.trim() : 'SEO Executive',
        phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
        status: 'ACTIVE',
        emailVerified: true
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        customRole: true,
        phone: true,
        status: true,
        createdAt: true
      }
    });

    await recordSeoAuditLog(
      actor,
      'SEO_ACCOUNT_CREATED',
      newUser.id,
      `Created SEO specialist account ${newUser.email} (${newUser.customRole})`,
      req
    );

    return NextResponse.json({
      success: true,
      user: newUser,
      message: `Account created successfully for ${newUser.name} with Login ID: ${newUser.email}`
    });
  } catch (err: any) {
    console.error('[SEO Team POST Error]:', err);
    return NextResponse.json({ error: err.message || 'Failed to create SEO specialist.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const actor = await getCurrentUser();
    if (!actor) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasSeoManagerAccess(actor)) {
      return NextResponse.json(
        { error: 'Forbidden: Only authorized SEO Managers or Administrators can delete SEO accounts.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get('userId');

    if (!userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }

    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    if (target.email === 'seo@morenateach.com') {
      return NextResponse.json({ error: 'Cannot delete the primary root SEO Administrator account.' }, { status: 403 });
    }
    if (target.id === actor.id) {
      return NextResponse.json({ error: 'Cannot delete your own active account.' }, { status: 403 });
    }
    if (!SEO_ROLES.includes(target.role) || !canManageTargetSpecialist(actor, target.role)) {
      return NextResponse.json(
        { error: 'Forbidden: You are not authorized to delete this account.' },
        { status: 403 }
      );
    }

    await prisma.user.delete({ where: { id: userId } });

    await recordSeoAuditLog(
      actor,
      'SEO_ACCOUNT_DELETED',
      target.id,
      `Deleted SEO specialist account ${target.email} (${target.role})`,
      req
    );

    return NextResponse.json({ success: true, message: `User ${target.name} removed successfully.` });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to remove user.' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const actor = await getCurrentUser();
    if (!actor) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasSeoReadAccess(actor)) {
      return NextResponse.json({ error: 'Forbidden: SEO Portal privileges required.' }, { status: 403 });
    }

    const body = await req.json();
    const {
      userId,
      email,
      name,
      phone,
      customRole,
      currentPassword,
      newPassword,
      role: submittedRole,
      permissions: submittedPermissions,
      sessionVersion: submittedSessionVersion
    } = body;

    if (
      submittedRole !== undefined ||
      submittedPermissions !== undefined ||
      submittedSessionVersion !== undefined
    ) {
      return NextResponse.json(
        { error: 'Forbidden: Role, permission, and sessionVersion fields cannot be modified through this endpoint.' },
        { status: 403 }
      );
    }

    let target = null;
    if (userId) {
      target = await prisma.user.findUnique({ where: { id: userId } });
    } else if (email && typeof email === 'string') {
      target = await prisma.user.findFirst({ where: { email: email.toLowerCase().trim() } });
    } else {
      target = await prisma.user.findUnique({ where: { id: actor.id } });
    }

    if (!target) {
      return NextResponse.json({ error: 'Specialist account not found in database.' }, { status: 404 });
    }

    const isSelfUpdate = target.id === actor.id;
    const isAdminReset = !isSelfUpdate;

    if (isAdminReset && !canManageTargetSpecialist(actor, target.role)) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to update this account.' },
        { status: 403 }
      );
    }

    const updateData: any = {};

    // Password Update validation
    if (newPassword !== undefined && newPassword !== null && String(newPassword).trim() !== '') {
      const trimmedNew = String(newPassword).trim();
      if (trimmedNew.length < 8) {
        return NextResponse.json(
          { error: 'New password must be at least 8 characters long.' },
          { status: 400 }
        );
      }

      // Self-service password change MUST verify currentPassword
      if (isSelfUpdate) {
        if (!currentPassword || typeof currentPassword !== 'string') {
          return NextResponse.json(
            { error: 'Current password is required to change your password.' },
            { status: 400 }
          );
        }
        const isMatch = await verifyPassword(currentPassword, target.password);
        if (!isMatch) {
          return NextResponse.json({ error: 'Current password does not match.' }, { status: 400 });
        }
      }

      updateData.password = await hashPassword(trimmedNew);
      // Invalidate all existing sessions for the target user on password update/reset
      updateData.sessionVersion = { increment: 1 };
    }

    if (name && typeof name === 'string' && name.trim().length >= 2) {
      updateData.name = name.trim();
    }
    if (phone !== undefined) {
      updateData.phone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;
    }
    if (customRole && typeof customRole === 'string' && customRole.trim() && !isSelfUpdate) {
      updateData.customRole = customRole.trim();
    }

    let updatedUser: any = target;
    if (Object.keys(updateData).length > 0) {
      updatedUser = await prisma.user.update({
        where: { id: target.id },
        data: updateData,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          customRole: true,
          status: true,
          avatar: true,
          createdAt: true
        }
      });

      if (updateData.password) {
        await recordSeoAuditLog(
          actor,
          isAdminReset ? 'SEO_ADMIN_PASSWORD_RESET' : 'SEO_SELF_PASSWORD_CHANGE',
          target.id,
          `${isAdminReset ? 'Administrative password reset' : 'Self-service password change'} for ${target.email}`,
          req
        );
      } else if (updateData.customRole) {
        await recordSeoAuditLog(
          actor,
          'SEO_ACCOUNT_UPDATED',
          target.id,
          `Updated SEO role/profile for ${target.email} (${updateData.customRole})`,
          req
        );
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Specialist settings updated successfully! ✓',
      user: {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        phone: updatedUser.phone || null,
        role: updatedUser.role,
        customRole: updatedUser.customRole || null
      }
    });
  } catch (err: any) {
    console.error('[SEO Team PUT Error]:', err);
    return NextResponse.json({ error: err.message || 'Failed to update settings.' }, { status: 500 });
  }
}
