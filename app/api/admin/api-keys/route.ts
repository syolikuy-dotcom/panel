import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  generateApiKeySecret,
  toApplicationApiKeySummary,
} from '@/lib/auth';
import {
  createApplicationApiKeyRecord,
  deleteApplicationApiKeyRecord,
  listAllApplicationApiKeys,
  recordAuditLog,
} from '@/lib/db';
import { requireAdmin } from '@/lib/guards';
import {
  clearAllRateLimitBlocks,
  getClientIp,
  getSecurityRateLimitStats,
  listActiveRateLimitBlocks,
  unblockRateLimitKey,
} from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';
import type { ApplicationApiPermissions } from '@/lib/types';

const accessLevelEnum = z.enum(['none', 'read', 'write']);

const createAppKeySchema = z.object({
  action: z.literal('create_application_key'),
  memo: z.string().trim().min(2, 'Deskripsi/memo minimal 2 karakter.').max(80),
  permissions: z.object({
    users: accessLevelEnum,
    servers: accessLevelEnum,
    nodes: accessLevelEnum,
    allocations: accessLevelEnum,
  }),
});

const unblockKeySchema = z.object({
  action: z.literal('unblock_rate_limit'),
  key: z.string().trim().min(1),
});

const clearRateLimitsSchema = z.object({
  action: z.literal('clear_all_rate_limits'),
});

const deleteAppKeySchema = z.object({
  action: z.literal('delete_application_key'),
  keyId: z.string().trim().min(1),
});

const postAdminApiSchema = z.discriminatedUnion('action', [
  createAppKeySchema,
  unblockKeySchema,
  clearRateLimitsSchema,
  deleteAppKeySchema,
]);

export async function GET(req: NextRequest) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const keys = listAllApplicationApiKeys().map(toApplicationApiKeySummary);
  const rateLimits = getSecurityRateLimitStats();
  const activeBlocks = listActiveRateLimitBlocks();

  return NextResponse.json({
    applicationKeys: keys,
    rateLimits,
    activeBlocks,
  });
}

export async function POST(req: NextRequest) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = postAdminApiSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Permintaan tidak valid.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(req);
    const data = parsed.data;

    if (data.action === 'create_application_key') {
      const perms = data.permissions as ApplicationApiPermissions;
      const hasAnyPerm = Object.values(perms).some((v) => v !== 'none');
      if (!hasAnyPerm) {
        return NextResponse.json(
          { error: 'Berikan minimal satu izin Read atau Write untuk Application API key.' },
          { status: 400 }
        );
      }

      const { rawKey, prefix, keyHash } = generateApiKeySecret('plta');
      const record = await createApplicationApiKeyRecord({
        createdByUserId: adminCheck.user.id,
        memo: data.memo,
        prefix,
        keyHash,
        permissions: perms,
      });

      await recordAuditLog({
        actorId: adminCheck.user.id,
        actorEmail: adminCheck.user.email,
        actorName: adminCheck.user.name,
        category: 'api',
        action: 'plta.key.create',
        detail: `Membuat Application API key "${record.memo}" (${record.prefix}...)`,
        ip,
      });

      return NextResponse.json(
        {
          applicationKey: toApplicationApiKeySummary(record),
          rawKey,
        },
        { status: 201 }
      );
    }

    if (data.action === 'unblock_rate_limit') {
      const removed = unblockRateLimitKey(data.key);
      if (removed) {
        await recordAuditLog({
          actorId: adminCheck.user.id,
          actorEmail: adminCheck.user.email,
          actorName: adminCheck.user.name,
          category: 'admin',
          action: 'security.rate_limit.unblock',
          detail: `Membuka blokir rate-limit untuk kunci "${data.key}"`,
          ip,
        });
      }
      return NextResponse.json({
        ok: true,
        removed,
        rateLimits: getSecurityRateLimitStats(),
        activeBlocks: listActiveRateLimitBlocks(),
      });
    }

    if (data.action === 'delete_application_key') {
      const removed = await deleteApplicationApiKeyRecord(data.keyId);
      if (!removed) {
        return NextResponse.json({ error: 'Application API key tidak ditemukan.' }, { status: 404 });
      }
      await recordAuditLog({
        actorId: adminCheck.user.id,
        actorEmail: adminCheck.user.email,
        actorName: adminCheck.user.name,
        category: 'api',
        action: 'plta.key.revoke',
        detail: `Mencabut Application API key "${removed.memo}" (${removed.prefix}...)`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    const clearedCount = clearAllRateLimitBlocks();
    await recordAuditLog({
      actorId: adminCheck.user.id,
      actorEmail: adminCheck.user.email,
      actorName: adminCheck.user.name,
      category: 'admin',
      action: 'security.rate_limit.clear_all',
      detail: `Membersihkan ${clearedCount} blokir aktif rate-limiter`,
      ip,
    });
    return NextResponse.json({
      ok: true,
      clearedCount,
      rateLimits: getSecurityRateLimitStats(),
      activeBlocks: listActiveRateLimitBlocks(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses permintaan admin API.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const { searchParams } = new URL(req.url);
  const keyId = searchParams.get('keyId') || '';
  if (!keyId) {
    return NextResponse.json({ error: 'ID Application API key wajib disertakan.' }, { status: 400 });
  }

  const removed = await deleteApplicationApiKeyRecord(keyId);
  if (!removed) {
    return NextResponse.json({ error: 'Application API key tidak ditemukan.' }, { status: 404 });
  }

  await recordAuditLog({
    actorId: adminCheck.user.id,
    actorEmail: adminCheck.user.email,
    actorName: adminCheck.user.name,
    category: 'api',
    action: 'plta.key.revoke',
    detail: `Mencabut Application API key "${removed.memo}" (${removed.prefix}...)`,
    ip: getClientIp(req),
  });

  return NextResponse.json({ ok: true });
}
