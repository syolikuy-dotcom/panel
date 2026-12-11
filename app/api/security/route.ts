import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  attachSessionCookie,
  generateApiKeySecret,
  signSessionToken,
  toApiKeySummary,
  toPublicUser,
} from '@/lib/auth';
import {
  bumpUserTokenVersion,
  countAllApiKeys,
  countAllApplicationApiKeys,
  createApiKeyRecord,
  deleteUserApiKey,
  listAllServers,
  listAllUsers,
  listAuditLogs,
  listUserApiKeys,
  recordAuditLog,
} from '@/lib/db';
import { requireAuth } from '@/lib/guards';
import {
  getClientIp,
  getSecurityRateLimitStats,
  listActiveRateLimitBlocks,
} from '@/lib/rate-limit';
import { getAbuseGuardSummary } from '@/lib/abuse-guard';
import { unwrapTransportBody } from '@/lib/transport';
import type { ApiKeyScope } from '@/lib/types';

const createKeySchema = z.object({
  action: z.literal('create_api_key'),
  name: z.string().trim().min(2, 'Nama API key minimal 2 karakter.').max(50),
  scopes: z
    .array(
      z.enum([
        'servers:read',
        'servers:write',
        'files:write',
        'databases:write',
        'backups:write',
        'schedules:write',
      ])
    )
    .min(1, 'Pilih minimal satu scope akses.'),
});

const revokeKeySchema = z.object({
  action: z.literal('revoke_api_key'),
  keyId: z.string().trim().min(1),
});

const revokeSessionsSchema = z.object({
  action: z.literal('revoke_sessions'),
});

const postSecuritySchema = z.discriminatedUnion('action', [
  createKeySchema,
  revokeKeySchema,
  revokeSessionsSchema,
]);

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  const user = auth.user;
  const apiKeys = listUserApiKeys(user.id).map(toApiKeySummary);
  const myLogs = listAuditLogs({ actorId: user.id, limit: 60 });

  const isAdmin = user.role === 'admin';
  const adminOverview = isAdmin
    ? {
        rateLimits: getSecurityRateLimitStats(),
        activeBlocks: listActiveRateLimitBlocks(),
        totalApiKeys: countAllApiKeys(),
        totalApplicationApiKeys: countAllApplicationApiKeys(),
        totalUsers: listAllUsers().length,
        totalServers: listAllServers().length,
        recentSystemLogs: listAuditLogs({ limit: 80 }),
        abuseGuard: getAbuseGuardSummary(),
      }
    : null;

  return NextResponse.json({
    user: toPublicUser(user),
    tokenVersion: user.tokenVersion ?? 1,
    apiKeys,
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

    if (data.action === 'create_api_key') {
      const { rawKey, prefix, keyHash } = generateApiKeySecret('pltc');
      const record = await createApiKeyRecord({
        userId: auth.user.id,
        name: data.name,
        prefix,
        keyHash,
        keyType: 'pltc',
        scopes: data.scopes as ApiKeyScope[],
      });

      await recordAuditLog({
        actorId: auth.user.id,
        actorEmail: auth.user.email,
        actorName: auth.user.name,
        category: 'security',
        action: 'api_key.create',
        detail: `Membuat API key "${record.name}" (${record.prefix}...)`,
        ip,
      });

      return NextResponse.json(
        {
          apiKey: toApiKeySummary(record),
          rawKey,
        },
        { status: 201 }
      );
    }

    const removed = await deleteUserApiKey(auth.user.id, data.keyId);
    if (!removed) {
      return NextResponse.json({ error: 'API key tidak ditemukan.' }, { status: 404 });
    }

    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'security',
      action: 'api_key.revoke',
      detail: `Mencabut API key "${removed.name}" (${removed.prefix}...)`,
      ip,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses aksi keamanan.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
