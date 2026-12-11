import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerDatabaseInstance,
  deleteServerDatabaseInstance,
  executeServerDatabaseQuery,
  exportServerDatabase,
  getDatabaseFileSizeBytes,
  inspectServerDatabase,
  rotateServerDatabasePassword,
} from '@/lib/databases';
import {
  getServerDatabaseById,
  listServerDatabases,
  recordAuditLog,
} from '@/lib/db';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

const createDbSchema = z.object({
  action: z.literal('create'),
  name: z
    .string()
    .trim()
    .min(2, 'Nama database minimal 2 karakter.')
    .max(32, 'Nama database maksimal 32 karakter.'),
});

const rotatePasswordSchema = z.object({
  action: z.literal('rotate_password'),
  databaseId: z.string().trim().min(1),
});

const queryDbSchema = z.object({
  action: z.literal('query'),
  databaseId: z.string().trim().min(1),
  sql: z.string().trim().min(1, 'Query SQL wajib diisi.').max(16_000),
});

const deleteDbSchema = z.object({
  action: z.literal('delete'),
  databaseId: z.string().trim().min(1),
});

const postDbSchema = z.discriminatedUnion('action', [
  createDbSchema,
  rotatePasswordSchema,
  queryDbSchema,
  deleteDbSchema,
]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'databases.manage', 'servers:read');
  if (access.error) return access.error;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'list';
  const databaseId = searchParams.get('databaseId') || '';

  try {
    if (mode === 'inspect') {
      if (!databaseId) {
        return NextResponse.json({ error: 'ID database wajib disertakan.' }, { status: 400 });
      }
      const inspected = inspectServerDatabase(id, databaseId);
      return NextResponse.json(inspected);
    }

    if (mode === 'export') {
      if (!databaseId) {
        return NextResponse.json({ error: 'ID database wajib disertakan.' }, { status: 400 });
      }
      const rawFmt = searchParams.get('format');
      const format = rawFmt === 'json' || rawFmt === 'sqlite' ? rawFmt : 'sql';
      const exported = exportServerDatabase(id, databaseId, format);
      const safeFilename = exported.filename.replace(/["\r\n]/g, '_');
      const bodyBytes =
        typeof exported.body === 'string'
          ? new TextEncoder().encode(exported.body)
          : new Uint8Array(exported.body);
      return new Response(bodyBytes, {
        status: 200,
        headers: {
          'Content-Type': exported.contentType,
          'Content-Disposition': `attachment; filename="${safeFilename}"`,
          'Content-Length': String(bodyBytes.byteLength),
          'Cache-Control': 'no-store',
        },
      });
    }

    const databases = listServerDatabases(id).map((db) => ({
      ...db,
      sizeBytes: getDatabaseFileSizeBytes(id, db.filename),
    }));

    return NextResponse.json({
      databases,
      maxDatabases: 8,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membaca database.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'databases.manage', ['databases:write', 'servers:write']);
  if (access.error) return access.error;

  const suspendedErr = ensureServerNotSuspended(access.server);
  if (suspendedErr) return suspendedErr;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = postDbSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Permintaan database tidak valid.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(req);
    const data = parsed.data;

    if (data.action === 'create') {
      const database = await createServerDatabaseInstance({
        serverId: id,
        name: data.name,
        createdBy: access.user.name,
      });
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'database',
        action: 'database.create',
        detail: `Membuat database SQLite "${database.name}" (user ${database.username})`,
        ip,
      });
      return NextResponse.json(
        { database: { ...database, sizeBytes: getDatabaseFileSizeBytes(id, database.filename) } },
        { status: 201 }
      );
    }

    if (data.action === 'rotate_password') {
      const updated = await rotateServerDatabasePassword(id, data.databaseId);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'database',
        action: 'database.rotate_password',
        detail: `Merotasi password database "${updated.name}"`,
        ip,
      });
      return NextResponse.json({
        database: { ...updated, sizeBytes: getDatabaseFileSizeBytes(id, updated.filename) },
      });
    }

    if (data.action === 'delete') {
      const removed = await deleteServerDatabaseInstance(id, data.databaseId);
      if (!removed) {
        return NextResponse.json({ error: 'Database tidak ditemukan.' }, { status: 404 });
      }
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'database',
        action: 'database.delete',
        detail: `Menghapus database "${removed.name}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    const targetDb = getServerDatabaseById(id, data.databaseId);
    if (!targetDb) {
      return NextResponse.json({ error: 'Database tidak ditemukan.' }, { status: 404 });
    }
    const result = executeServerDatabaseQuery(id, data.databaseId, data.sql);
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'database',
      action: 'database.query',
      detail: `Menjalankan query pada "${targetDb.name}": ${data.sql.replace(/\s+/g, ' ').slice(0, 70)}`,
      ip,
    });

    return NextResponse.json({
      result,
      sizeBytes: getDatabaseFileSizeBytes(id, targetDb.filename),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mengeksekusi aksi database.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'databases.manage', ['databases:write', 'servers:write']);
  if (access.error) return access.error;

  const suspendedErr = ensureServerNotSuspended(access.server);
  if (suspendedErr) return suspendedErr;

  try {
    const { searchParams } = new URL(req.url);
    const databaseId = searchParams.get('databaseId') || '';
    if (!databaseId) {
      return NextResponse.json({ error: 'ID database wajib disertakan.' }, { status: 400 });
    }

    const removed = await deleteServerDatabaseInstance(id, databaseId);
    if (!removed) {
      return NextResponse.json({ error: 'Database tidak ditemukan.' }, { status: 404 });
    }

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'database',
      action: 'database.delete',
      detail: `Menghapus database "${removed.name}"`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus database.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
