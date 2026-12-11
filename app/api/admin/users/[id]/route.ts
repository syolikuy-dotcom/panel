import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, toPublicUser } from '@/lib/auth';
import {
  bumpUserTokenVersion,
  deleteServerRecord,
  deleteUserRecord,
  getUserById,
  listAllServers,
  recordAuditLog,
  updateUserRecord,
} from '@/lib/db';
import { cleanupDeletedServerProcess, stopServerProcess } from '@/lib/processes';
import { requireAdmin } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import { unwrapTransportBody } from '@/lib/transport';
import type { AdminUserSummary, UserRole } from '@/lib/types';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const { id } = await context.params;
  const target = getUserById(id);
  if (!target) {
    return NextResponse.json({ error: 'User tidak ditemukan.' }, { status: 404 });
  }

  try {
    const body = unwrapTransportBody(await req.json());
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    if (body.action === 'revoke_sessions') {
      const updated = await bumpUserTokenVersion(id);
      const serverCount = listAllServers().filter((s) => s.ownerId === id).length;
      await recordAuditLog({
        actorId: adminCheck.user.id,
        actorEmail: adminCheck.user.email,
        actorName: adminCheck.user.name,
        category: 'admin',
        action: 'admin.user.revoke_sessions',
        detail: `Mencabut seluruh sesi aktif user ${updated.email} (v${updated.tokenVersion ?? 1})`,
        ip: getClientIp(req),
      });
      return NextResponse.json({
        user: { ...toPublicUser(updated), serverCount } satisfies AdminUserSummary,
      });
    }

    const patch: Parameters<typeof updateUserRecord>[1] = {};
    const changedFields: string[] = [];

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 2 || name.length > 60) {
        return NextResponse.json(
          { error: 'Nama lengkap harus antara 2 hingga 60 karakter.' },
          { status: 400 }
        );
      }
      patch.name = name;
      if (name !== target.name) changedFields.push('nama');
    }

    if (body.email !== undefined) {
      if (typeof body.email !== 'string') {
        return NextResponse.json({ error: 'Email tidak valid.' }, { status: 400 });
      }
      patch.email = validateEmail(body.email);
      if (patch.email !== target.email) changedFields.push('email');
    }

    if (body.role !== undefined) {
      const nextRole: UserRole = body.role === 'admin' ? 'admin' : 'user';
      if (id === adminCheck.user.id && nextRole !== 'admin') {
        return NextResponse.json(
          { error: 'Anda tidak dapat menurunkan role akun Anda sendiri.' },
          { status: 400 }
        );
      }
      patch.role = nextRole;
      if (nextRole !== target.role) changedFields.push(`role -> ${nextRole}`);
    }

    if (body.suspended !== undefined) {
      const nextSuspended = Boolean(body.suspended);
      if (nextSuspended && id === adminCheck.user.id) {
        return NextResponse.json(
          { error: 'Anda tidak dapat men-suspend akun Anda sendiri.' },
          { status: 400 }
        );
      }
      patch.suspended = nextSuspended;
      if (nextSuspended) {
        patch.suspendedReason =
          typeof body.suspendedReason === 'string' && body.suspendedReason.trim()
            ? body.suspendedReason.trim().slice(0, 200)
            : 'Disuspend oleh administrator';
        patch.suspendedAt = new Date().toISOString();
        changedFields.push('suspend');
      } else {
        patch.suspendedReason = null;
        patch.suspendedAt = null;
        changedFields.push('unsuspend');
      }
    }

    if (body.password !== undefined && body.password !== '') {
      if (
        typeof body.password !== 'string' ||
        !body.password.trim() ||
        body.password.length < 6 ||
        body.password.length > 128
      ) {
        return NextResponse.json(
          { error: 'Password baru minimal 6 karakter dan tidak boleh hanya spasi.' },
          { status: 400 }
        );
      }
      patch.passwordHash = hashPassword(body.password);
      changedFields.push('reset password');
    }

    const updated = await updateUserRecord(id, patch);

    if (patch.suspended === true) {
      for (const srv of listAllServers()) {
        if (srv.ownerId === id) {
          await stopServerProcess(srv.id, true);
        }
      }
    }

    const serverCount = listAllServers().filter((s) => s.ownerId === id).length;

    await recordAuditLog({
      actorId: adminCheck.user.id,
      actorEmail: adminCheck.user.email,
      actorName: adminCheck.user.name,
      category: 'admin',
      action: 'admin.user.update',
      detail: `Memperbarui user ${updated.email}${changedFields.length > 0 ? ` (${changedFields.join(', ')})` : ''}`,
      ip: getClientIp(req),
    });

    return NextResponse.json({
      user: { ...toPublicUser(updated), serverCount } satisfies AdminUserSummary,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui user.';
    const status = message.includes('digunakan') ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

async function handleDeleteUser(
  req: NextRequest,
  adminUser: { id: string; email: string; name: string },
  id: string
) {
  if (id === adminUser.id) {
    return NextResponse.json(
      { error: 'Anda tidak dapat menghapus akun yang sedang digunakan.' },
      { status: 400 }
    );
  }

  const target = getUserById(id);
  if (!target) {
    return NextResponse.json({ error: 'User tidak ditemukan.' }, { status: 404 });
  }

  try {
    const ownedServers = listAllServers().filter((s) => s.ownerId === id);
    for (const srv of ownedServers) {
      await stopServerProcess(srv.id, true);
      await deleteServerRecord(srv.id);
      cleanupDeletedServerProcess(srv.id);
    }

    await deleteUserRecord(id);
    await recordAuditLog({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      actorName: adminUser.name,
      category: 'admin',
      action: 'admin.user.delete',
      detail: `Menghapus user ${target.email} beserta ${ownedServers.length} server`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ ok: true, deletedServers: ownedServers.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus user.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const { id } = await context.params;
  try {
    const body = unwrapTransportBody(await req.json());
    if (body.action === 'delete') {
      return await handleDeleteUser(req, adminCheck.user, id);
    }
    return NextResponse.json({ error: 'Aksi user tidak valid.' }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Payload tidak valid.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const { id } = await context.params;
  return handleDeleteUser(req, adminCheck.user, id);
}
