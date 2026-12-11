import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerBackup,
  readServerBackupFile,
  removeServerBackup,
  restoreServerBackup,
} from '@/lib/backups';
import {
  getServerBackupById,
  listServerBackups,
  recordAuditLog,
  updateServerBackupRecord,
} from '@/lib/db';
import { requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

const backupPostSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().max(64).optional(),
  }),
  z.object({
    action: z.literal('toggle-lock'),
    backupId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('restore'),
    backupId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('delete'),
    backupId: z.string().trim().min(1),
  }),
]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'backups.manage', 'servers:read');
  if (access.error) return access.error;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode');
  const backupId = searchParams.get('backupId') || '';

  if (mode === 'download') {
    try {
      const file = readServerBackupFile(id, backupId);
      const safeName = file.filename.replace(/["\r\n]/g, '_');
      return new Response(new Uint8Array(file.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'Content-Length': String(file.buffer.length),
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunduh backup.';
      return NextResponse.json({ error: msg }, { status: 404 });
    }
  }

  return NextResponse.json({
    backups: listServerBackups(id),
    maxBackups: 10,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'backups.manage', 'backups:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = backupPostSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Payload backup tidak valid.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(req);
    const data = parsed.data;

    if (data.action === 'create') {
      const backup = await createServerBackup(id, data.name || '', access.user.name);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'backup',
        action: 'backup.create',
        detail: `Membuat snapshot "${backup.name}" (${backup.fileCount} file)`,
        ip,
      });
      return NextResponse.json({ backup }, { status: 201 });
    }

    if (data.action === 'toggle-lock') {
      const existing = getServerBackupById(id, data.backupId);
      if (!existing) {
        return NextResponse.json({ error: 'Backup tidak ditemukan.' }, { status: 404 });
      }
      const updated = await updateServerBackupRecord(id, data.backupId, {
        locked: !existing.locked,
      });
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'backup',
        action: updated.locked ? 'backup.lock' : 'backup.unlock',
        detail: `${updated.locked ? 'Mengunci' : 'Membuka kunci'} backup "${updated.name}"`,
        ip,
      });
      return NextResponse.json({ backup: updated });
    }

    if (data.action === 'delete') {
      const removed = await removeServerBackup(id, data.backupId);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'backup',
        action: 'backup.delete',
        detail: `Menghapus backup "${removed.name}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    const restored = await restoreServerBackup(id, data.backupId);
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'backup',
      action: 'backup.restore',
      detail: `Memulihkan workspace dari backup "${restored.name}"`,
      ip,
    });
    return NextResponse.json({ ok: true, backup: restored });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memproses backup.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'backups.manage', 'backups:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const { searchParams } = new URL(req.url);
    const backupId = searchParams.get('backupId') || '';
    if (!backupId) {
      return NextResponse.json({ error: 'ID backup wajib disertakan.' }, { status: 400 });
    }

    const removed = await removeServerBackup(id, backupId);
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'backup',
      action: 'backup.delete',
      detail: `Menghapus backup "${removed.name}"`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus backup.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
