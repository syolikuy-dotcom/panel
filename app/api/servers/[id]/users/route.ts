import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getUserByEmail,
  getUserById,
  listServerSubusers,
  recordAuditLog,
  removeServerSubuser,
  upsertServerSubuser,
} from '@/lib/db';
import { requireServerAccess } from '@/lib/guards';
import { ALL_SERVER_PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import { unwrapTransportBody } from '@/lib/transport';
import type { ServerPermission } from '@/lib/types';

const permissionEnum = z.enum([
  'console.read',
  'console.write',
  'power.control',
  'files.read',
  'files.write',
  'databases.manage',
  'backups.manage',
  'schedules.manage',
  'settings.manage',
  'users.manage',
  'activity.read',
]);

const upsertSubuserSchema = z.object({
  email: z.string().trim().email('Format email tidak valid.'),
  permissions: z
    .array(permissionEnum)
    .min(1, 'Pilih minimal satu izin akses untuk kolaborator.'),
});

const deleteSubuserSchema = z.object({
  action: z.literal('delete'),
  subuserId: z.string().trim().min(1),
});

const postSubuserSchema = z.union([deleteSubuserSchema, upsertSubuserSchema]);

const patchSubuserSchema = z.object({
  subuserId: z.string().trim().min(1),
  permissions: z
    .array(permissionEnum)
    .min(1, 'Pilih minimal satu izin akses untuk kolaborator.'),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'users.manage', 'servers:read');
  if (access.error) return access.error;

  const owner = getUserById(access.server.ownerId);
  const subusers = listServerSubusers(id);

  return NextResponse.json({
    owner: owner
      ? { id: owner.id, name: owner.name, email: owner.email, role: owner.role }
      : null,
    subusers,
    availablePermissions: ALL_SERVER_PERMISSIONS,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'users.manage', 'servers:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = postSubuserSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Data kolaborator tidak valid.' },
        { status: 400 }
      );
    }

    if (!('email' in parsed.data)) {
      const removed = await removeServerSubuser(id, parsed.data.subuserId);
      if (!removed) {
        return NextResponse.json({ error: 'Kolaborator tidak ditemukan.' }, { status: 404 });
      }
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'subuser',
        action: 'subuser.remove',
        detail: `Mencabut akses kolaborator ${removed.email}`,
        ip: getClientIp(req),
      });
      return NextResponse.json({ ok: true });
    }

    const email = validateEmail(parsed.data.email);
    const targetUser = getUserByEmail(email);
    if (!targetUser) {
      return NextResponse.json(
        { error: `User dengan email "${email}" belum terdaftar di panel ini.` },
        { status: 404 }
      );
    }

    if (targetUser.suspended) {
      return NextResponse.json(
        { error: `Akun "${targetUser.email}" sedang disuspend dan tidak dapat dijadikan kolaborator.` },
        { status: 400 }
      );
    }

    if (targetUser.id === access.server.ownerId) {
      return NextResponse.json(
        { error: 'Pemilik utama server sudah memiliki semua izin penuh.' },
        { status: 400 }
      );
    }

    const subuser = await upsertServerSubuser({
      serverId: id,
      userId: targetUser.id,
      email: targetUser.email,
      name: targetUser.name,
      permissions: parsed.data.permissions as ServerPermission[],
    });

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'subuser',
      action: 'subuser.invite',
      detail: `Memberikan ${subuser.permissions.length} izin kepada ${targetUser.email}`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ subuser }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menambahkan kolaborator.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'users.manage', 'servers:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = patchSubuserSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Payload pembaruan izin tidak valid.' },
        { status: 400 }
      );
    }

    const existing = listServerSubusers(id).find((s) => s.id === parsed.data.subuserId);
    if (!existing) {
      return NextResponse.json({ error: 'Kolaborator tidak ditemukan.' }, { status: 404 });
    }

    const updated = await upsertServerSubuser({
      serverId: id,
      userId: existing.userId,
      email: existing.email,
      name: existing.name,
      permissions: parsed.data.permissions as ServerPermission[],
    });

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'subuser',
      action: 'subuser.update',
      detail: `Memperbarui izin ${updated.email} (${updated.permissions.length} izin)`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ subuser: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memperbarui kolaborator.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'users.manage', 'servers:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  const { searchParams } = new URL(req.url);
  const subuserId = searchParams.get('subuserId') || '';
  if (!subuserId) {
    return NextResponse.json({ error: 'ID kolaborator wajib disertakan.' }, { status: 400 });
  }

  const removed = await removeServerSubuser(id, subuserId);
  if (!removed) {
    return NextResponse.json({ error: 'Kolaborator tidak ditemukan.' }, { status: 404 });
  }

  await recordAuditLog({
    serverId: id,
    serverName: access.server.name,
    actorId: access.user.id,
    actorEmail: access.user.email,
    actorName: access.user.name,
    category: 'subuser',
    action: 'subuser.remove',
    detail: `Mencabut akses kolaborator ${removed.email}`,
    ip: getClientIp(req),
  });

  return NextResponse.json({ ok: true });
}
