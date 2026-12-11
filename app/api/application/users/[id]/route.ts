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
import { requireApplicationAuth } from '@/lib/guards';
import { cleanupDeletedServerProcess, stopServerProcess } from '@/lib/processes';
import { getClientIp } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import { unwrapTransportBody } from '@/lib/transport';
import type { UserRole } from '@/lib/types';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'users', 'read');
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const user = getUserById(id);
  if (!user) {
    return NextResponse.json({ error: 'User tidak ditemukan.' }, { status: 404 });
  }

  const ownedServers = listAllServers().filter((s) => s.ownerId === id);

  return NextResponse.json({
    object: 'user',
    attributes: {
      ...toPublicUser(user),
      serverCount: ownedServers.length,
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'users', 'write');
  if (auth.error) return auth.error;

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
      await recordAuditLog({
        actorId: auth.user.id,
        actorEmail: auth.user.email,
        actorName: auth.user.name,
        category: 'api',
        action: 'plta.user.revoke_sessions',
        detail: `Mencabut seluruh sesi aktif ${updated.email} via Application API`,
        ip: getClientIp(req),
      });
      return NextResponse.json({
        object: 'user',
        attributes: {
          ...toPublicUser(updated),
          serverCount: listAllServers().filter((s) => s.ownerId === id).length,
        },
      });
    }

    const patch: Parameters<typeof updateUserRecord>[1] = {};
    const changes: string[] = [];

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 2 || name.length > 60) {
        return NextResponse.json({ error: 'Nama harus antara 2 hingga 60 karakter.' }, { status: 400 });
      }
      patch.name = name;
      changes.push('nama');
    }

    if (body.email !== undefined) {
      if (typeof body.email !== 'string') {
        return NextResponse.json({ error: 'Email tidak valid.' }, { status: 400 });
      }
      patch.email = validateEmail(body.email);
      changes.push('email');
    }

    if (body.role !== undefined) {
      const nextRole: UserRole = body.role === 'admin' ? 'admin' : 'user';
      if (id === auth.user.id && nextRole !== 'admin') {
        return NextResponse.json(
          { error: 'Tidak dapat menurunkan role akun Anda sendiri.' },
          { status: 400 }
        );
      }
      patch.role = nextRole;
      changes.push(`role -> ${nextRole}`);
    }

    if (body.password !== undefined && body.password !== '') {
      if (
        typeof body.password !== 'string' ||
        !body.password.trim() ||
        body.password.length < 6 ||
        body.password.length > 128
      ) {
        return NextResponse.json({ error: 'Password minimal 6 karakter.' }, { status: 400 });
      }
      patch.passwordHash = hashPassword(body.password);
      changes.push('password');
    }

    if (body.suspended !== undefined) {
      const suspendBool = Boolean(body.suspended);
      if (suspendBool && id === auth.user.id) {
        return NextResponse.json(
          { error: 'Tidak dapat men-suspend akun sendiri.' },
          { status: 400 }
        );
      }
      patch.suspended = suspendBool;
      if (suspendBool) {
        patch.suspendedReason =
          typeof body.suspendedReason === 'string' && body.suspendedReason.trim()
            ? body.suspendedReason.trim().slice(0, 200)
            : 'Disuspend oleh administrator';
        patch.suspendedAt = new Date().toISOString();
        changes.push('suspended');
      } else {
        patch.suspendedReason = null;
        patch.suspendedAt = null;
        changes.push('unsuspended');
      }
    }

    const updated = await updateUserRecord(id, patch);

    if (patch.suspended === true) {
      for (const srv of listAllServers()) {
        if (srv.ownerId === id) {
          await stopServerProcess(srv.id, true);
        }
      }
    }

    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'api',
      action: 'plta.user.update',
      detail: `Memperbarui ${updated.email}${changes.length > 0 ? ` (${changes.join(', ')})` : ''} via Application API`,
      ip: getClientIp(req),
    });

    return NextResponse.json({
      object: 'user',
      attributes: {
        ...toPublicUser(updated),
        serverCount: listAllServers().filter((s) => s.ownerId === id).length,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui user.';
    const status = message.includes('digunakan') ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'users', 'write');
  if (auth.error) return auth.error;

  const { id } = await context.params;
  if (id === auth.user.id) {
    return NextResponse.json(
      { error: 'Tidak dapat menghapus akun sendiri.' },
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
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'api',
      action: 'plta.user.delete',
      detail: `Menghapus user ${target.email} (${ownedServers.length} server) via Application API`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ ok: true, deletedServers: ownedServers.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus user.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
