import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser, requireSuperAdmin, handleAuthError } from '@/lib/auth';
import { createAuditLog } from '@/lib/audit';
import { DASHBOARD_MODULES, DEFAULT_MODULE_VISIBILITY } from '@/lib/dashboard-modules';

const SETTING_KEY = 'dashboard_module_visibility';

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const row = await prisma.platformSetting.findUnique({
      where: { key: SETTING_KEY }
    });

    let stored: Record<string, boolean> = {};
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object') {
          stored = parsed;
        }
      } catch {}
    }

    const modules: Record<string, boolean> = { ...DEFAULT_MODULE_VISIBILITY };
    for (const def of DASHBOARD_MODULES) {
      if (typeof stored[def.key] === 'boolean') {
        modules[def.key] = stored[def.key];
      }
    }

    return NextResponse.json({
      modules
    });
  } catch (err) {
    return handleAuthError(err);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const actor = await requireSuperAdmin();
    const body = await req.json().catch(() => null);
    if (!body || typeof body.modules !== 'object' || body.modules === null) {
      return NextResponse.json({ error: 'Invalid payload: modules map is required.' }, { status: 400 });
    }

    const allowedKeys = new Set(DASHBOARD_MODULES.map((m) => m.key));
    const sanitized: Record<string, boolean> = { ...DEFAULT_MODULE_VISIBILITY };
    for (const [k, v] of Object.entries(body.modules)) {
      if (allowedKeys.has(k) && typeof v === 'boolean') {
        sanitized[k] = v;
      }
    }

    await prisma.platformSetting.upsert({
      where: { key: SETTING_KEY },
      create: {
        key: SETTING_KEY,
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
      action: 'DASHBOARD_MODULES_UPDATED',
      entity: 'PlatformSetting',
      entityId: SETTING_KEY,
      description: `Updated dashboard module visibility (${Object.values(sanitized).filter(Boolean).length}/${DASHBOARD_MODULES.length} enabled)`,
      req
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      modules: sanitized
    });
  } catch (err) {
    return handleAuthError(err);
  }
}
