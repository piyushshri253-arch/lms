import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser, requireSuperAdmin, handleAuthError } from '@/lib/auth';
import { createAuditLog } from '@/lib/audit';
import {
  DASHBOARD_MODULES,
  DEFAULT_MODULE_VISIBILITY,
  INSTRUCTOR_PORTAL_MODULES,
  DEFAULT_INSTRUCTOR_MODULES,
  STUDENT_PORTAL_MODULES,
  DEFAULT_STUDENT_MODULES
} from '@/lib/dashboard-modules';

const USER_PREFIX = 'user_modules_';
const GLOBAL_KEY = 'dashboard_module_visibility';

function parseBoolMap(raw?: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'boolean') out[k] = v;
      }
      return out;
    }
  } catch {}
  return {};
}

export async function GET(req: NextRequest) {
  try {
    const selfMode = req.nextUrl.searchParams.get('self') === '1';

    if (selfMode) {
      const user = await getCurrentUser();
      if (!user) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
      }
      const [globalRow, userRow] = await Promise.all([
        prisma.platformSetting.findUnique({ where: { key: GLOBAL_KEY } }),
        prisma.platformSetting.findUnique({ where: { key: `${USER_PREFIX}${user.id}` } })
      ]);
      const globalMap = parseBoolMap(globalRow?.value);
      const userMap = parseBoolMap(userRow?.value);
      return NextResponse.json({
        userId: user.id,
        role: user.role,
        modules: {
          ...DEFAULT_MODULE_VISIBILITY,
          ...DEFAULT_INSTRUCTOR_MODULES,
          ...DEFAULT_STUDENT_MODULES,
          ...globalMap,
          ...userMap
        }
      });
    }

    await requireSuperAdmin();

    const [users, settingRows] = await Promise.all([
      prisma.user.findMany({
        where: {
          role: {
            in: ['INSTRUCTOR', 'ADMIN', 'LMS_ADMIN', 'REVIEWER', 'AUDITOR', 'SEO_MANAGER', 'SEO_SPECIALIST', 'STUDENT']
          }
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          avatar: true,
          status: true
        },
        orderBy: [{ role: 'asc' }, { name: 'asc' }]
      }),
      prisma.platformSetting.findMany({
        where: { key: { startsWith: USER_PREFIX } }
      })
    ]);

    const userOverrides: Record<string, Record<string, boolean>> = {};
    for (const row of settingRows) {
      const uid = row.key.slice(USER_PREFIX.length);
      userOverrides[uid] = parseBoolMap(row.value);
    }

    return NextResponse.json({ users, userOverrides });
  } catch (err) {
    return handleAuthError(err);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const actor = await requireSuperAdmin();
    const body = await req.json().catch(() => null);
    const targetUserId = typeof body?.userId === 'string' ? body.userId.trim() : '';
    if (!targetUserId || !body?.modules || typeof body.modules !== 'object') {
      return NextResponse.json({ error: 'userId and modules map are required.' }, { status: 400 });
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, name: true, email: true, role: true }
    });
    if (!targetUser) {
      return NextResponse.json({ error: 'Target user not found.' }, { status: 404 });
    }

    const allowedKeys = new Set([
      ...DASHBOARD_MODULES.map((m) => m.key),
      ...INSTRUCTOR_PORTAL_MODULES.map((m) => m.key),
      ...STUDENT_PORTAL_MODULES.map((m) => m.key)
    ]);

    const sanitized: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(body.modules)) {
      if (allowedKeys.has(k) && typeof v === 'boolean') {
        sanitized[k] = v;
      }
    }

    await prisma.platformSetting.upsert({
      where: { key: `${USER_PREFIX}${targetUserId}` },
      create: {
        key: `${USER_PREFIX}${targetUserId}`,
        value: JSON.stringify(sanitized)
      },
      update: {
        value: JSON.stringify(sanitized)
      }
    });

    await createAuditLog({
      organizationId: actor.organizationId || null,
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'USER_MODULES_UPDATED',
      entity: 'User',
      entityId: targetUser.id,
      description: `Updated dashboard module permissions for ${targetUser.name} (${targetUser.email}, ${targetUser.role})`,
      req
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      userId: targetUserId,
      modules: sanitized
    });
  } catch (err) {
    return handleAuthError(err);
  }
}
