import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  attachSessionCookie,
  extractSessionFromRequest,
  hashPassword,
  signSessionToken,
  toPublicUser,
  verifyPassword,
} from '@/lib/auth';
import { getUserById, recordAuditLog, updateUserRecord } from '@/lib/db';
import { requireAuth } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter.').max(60, 'Nama maksimal 60 karakter.').optional(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(6, 'Password baru minimal 6 karakter.').max(128).optional(),
});

export async function GET(req: NextRequest) {
  const session = extractSessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ user: null }, { status: 200 });
  }

  const user = getUserById(session.userId);
  if (!user || user.suspended) {
    return NextResponse.json({ user: null }, { status: 200 });
  }

  const currentVersion = user.tokenVersion ?? 1;
  const tokenVersion = session.tokenVersion ?? 1;
  if (tokenVersion !== currentVersion) {
    return NextResponse.json({ user: null }, { status: 200 });
  }

  return NextResponse.json({ user: toPublicUser(user) });
}

export async function PATCH(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  const user = auth.user;

  try {
    const rawBody = unwrapTransportBody(await req.json());
    const parsed = updateProfileSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Data profil tidak valid.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { name, currentPassword, newPassword } = parsed.data;
    const patch: { name?: string; passwordHash?: string } = {};

    if (name && name !== user.name) {
      patch.name = name;
    }

    if (newPassword) {
      if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
        return NextResponse.json(
          { error: 'Password saat ini salah.' },
          { status: 400 }
        );
      }
      patch.passwordHash = hashPassword(newPassword);
    }

    if (!patch.name && !patch.passwordHash) {
      return NextResponse.json({ user: toPublicUser(user) });
    }

    const updated = await updateUserRecord(user.id, patch);
    const token = signSessionToken(updated);

    await recordAuditLog({
      actorId: updated.id,
      actorEmail: updated.email,
      actorName: updated.name,
      category: 'security',
      action: patch.passwordHash ? 'account.password_changed' : 'account.profile_updated',
      detail: patch.passwordHash
        ? 'Mengubah password akun & mencabut sesi lama'
        : `Mengubah nama profil menjadi "${updated.name}"`,
      ip: getClientIp(req),
    });

    const res = NextResponse.json({
      user: toPublicUser(updated),
      token,
    });
    attachSessionCookie(res, token, req);
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui profil.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
