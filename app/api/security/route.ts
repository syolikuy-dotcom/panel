import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  attachSessionCookie,
  signSessionToken,
  toPublicUser,
} from '@/lib/auth';
import {
  bumpUserTokenVersion,
  listAllServers,
  listAllUsers,
  listAuditLogs,
  recordAuditLog,
} from '@/lib/db';
import { requireAuth } from '@/lib/guards';
import {
  clearAllRateLimitBlocks,
  getClientIp,
  getSecurityRateLimitStats,
  listActiveRateLimitBlocks,
  unblockRateLimitKey,
} from '@/lib/rate-limit';
import { getAbuseGuardSummary } from '@/lib/abuse-guard';
import { unwrapTransportBody } from '@/lib/transport';

const revokeSessionsSchema = z.object({
  action: z.literal('revoke_sessions'),
});

const unblockRateLimitSchema = z.object({
  action: z.literal('unblock_rate_limit'),
  key: z.string().trim().min(1, 'Key rate-limit wajib diisi.'),
});

const clearAllRateLimitsSchema = z.object({
  action: z.literal('clear_all_rate_limits'),
});

const postSecuritySchema = z.discriminatedUnion('action', [
  revokeSessionsSchema,
  unblockRateLimitSchema,
  clearAllRateLimitsSchema,
]);

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  const user = auth.user;
  const myLogs = listAuditLogs({ actorId: user.id, limit: 60 });

  const isAdmin = user.role === 'admin';
  const adminOverview = isAdmin
    ? {
        rateLimits: getSecurityRateLimitStats(),
        activeBlocks: listActiveRateLimitBlocks(),
        totalUsers: listAllUsers().length,
        totalServers: listAllServers().length,
        recentSystemLogs: listAuditLogs({ limit: 80 }),
        abuseGuard: getAbuseGuardSummary(),
      }
    : null;

  return NextResponse.json({
    user: toPublicUser(user),
    tokenVersion: user.tokenVersion ?? 1,
    logs: myLogs,
    adminOverview,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = postSecuritySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Aksi keamanan tidak valid.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(req);
    const data = parsed.data;

    if (data.action === 'revoke_sessions') {
      const updated = await bumpUserTokenVersion(auth.user.id);
      const freshToken = signSessionToken(updated);

      await recordAuditLog({
        actorId: updated.id,
        actorEmail: updated.email,
        actorName: updated.name,
        category: 'security',
        action: 'session.revoke_all',
        detail: `Mencabut seluruh sesi aktif lainnya (versi token v${updated.tokenVersion ?? 1})`,
        ip,
      });

      const res = NextResponse.json({
        ok: true,
        token: freshToken,
        tokenVersion: updated.tokenVersion ?? 1,
      });
      attachSessionCookie(res, freshToken, req);
      return res;
    }

    if (auth.user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Akses ditolak. Hanya administrator yang dapat mengelola blokir rate-limit.' },
        { status: 403 }
      );
    }

    if (data.action === 'unblock_rate_limit') {
      const removed = unblockRateLimitKey(data.key);
      if (removed) {
        await recordAuditLog({
          actorId: auth.user.id,
          actorEmail: auth.user.email,
          actorName: auth.user.name,
          category: 'admin',
          action: 'rate_limit.unblock',
          detail: `Membuka blokir rate-limit "${data.key}"`,
          ip,
        });
      }
      return NextResponse.json({ ok: true, removed });
    }

    const cleared = clearAllRateLimitBlocks();
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'admin',
      action: 'rate_limit.clear_all',
      detail: `Membersihkan ${cleared} blokir rate-limit aktif`,
      ip,
    });
    return NextResponse.json({ ok: true, cleared });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses aksi keamanan.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
