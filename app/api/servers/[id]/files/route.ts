import { NextRequest, NextResponse } from 'next/server';
import { recordAbuseIncident } from '@/lib/abuse-guard';
import { recordAuditLog } from '@/lib/db';
import { getImageMimeType } from '@/lib/file-types';
import {
  appendUploadChunk,
  archiveServerEntries,
  createServerEntry,
  deleteServerEntry,
  duplicateServerEntry,
  extractZipFile,
  finalizeChunkedUpload,
  listServerFiles,
  moveServerEntry,
  readServerFile,
  readServerFileRaw,
  renameServerEntry,
  searchServerFiles,
  writeServerFile,
} from '@/lib/files';
import { emitDomainChanged, emitFilesChanged } from '@/lib/events';
import { requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { decodeTransportParam, unwrapTransportBody } from '@/lib/transport';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'files.read', 'servers:read');
  if (access.error) return access.error;

  try {
    const { searchParams } = new URL(req.url);
    const mode = searchParams.get('mode') || 'list';
    const rawEp = searchParams.get('ep');
    const targetPath = rawEp ? decodeTransportParam(rawEp) : searchParams.get('path') || '';

    if (mode === 'download') {
      const file = readServerFileRaw(id, targetPath);
      const safeFilename = file.filename.replace(/["\r\n]/g, '_');
      return new Response(new Uint8Array(file.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${safeFilename}"`,
          'Content-Length': String(file.buffer.length),
          'Cache-Control': 'no-store',
        },
      });
    }

    if (mode === 'preview') {
      const mimeType = getImageMimeType(targetPath);
      if (!mimeType) {
        return NextResponse.json(
          { error: 'Tipe file ini tidak didukung untuk pratinjau gambar.' },
          { status: 400 }
        );
      }
      const file = readServerFileRaw(id, targetPath);
      return new Response(new Uint8Array(file.buffer), {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'X-Content-Type-Options': 'nosniff',
          'Content-Length': String(file.buffer.length),
          'Cache-Control': 'no-store',
        },
      });
    }

    if (mode === 'search') {
      const rawQuery = searchParams.get('q');
      const query = rawQuery !== null ? rawQuery : rawEp ? decodeTransportParam(rawEp) : '';
      const entries = searchServerFiles(id, query, 60);
      return NextResponse.json({ query, entries });
    }

    if (mode === 'read') {
      const file = readServerFile(id, targetPath);
      return NextResponse.json({ path: targetPath, ...file });
    }

    const entries = listServerFiles(id, targetPath);
    return NextResponse.json({ path: targetPath, entries });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membaca file.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'files.write', 'files:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const rawJson = await req.json();
    const body = unwrapTransportBody(rawJson);

    const action = typeof body.action === 'string' ? body.action : '';
    const filePath = typeof body.path === 'string' ? body.path : '';
    const newPath = typeof body.newPath === 'string' ? body.newPath : '';
    const currentDir = typeof body.currentDir === 'string' ? body.currentDir : '';
    const targetDir = typeof body.targetDir === 'string' ? body.targetDir : '';
    const pathsList = Array.isArray(body.paths)
      ? body.paths.filter((item): item is string => typeof item === 'string')
      : [];
    const ip = getClientIp(req);

    if (action === 'write') {
      if (typeof body.path !== 'string' || (body.content !== undefined && typeof body.content !== 'string')) {
        return NextResponse.json({ error: 'Path dan konten file harus berupa teks.' }, { status: 400 });
      }
      writeServerFile(
        id,
        filePath,
        typeof body.content === 'string' ? body.content : '',
        body.encoding === 'base64' ? 'base64' : 'utf8'
      );
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: body.encoding === 'base64' ? 'file.upload' : 'file.write',
        detail: `${body.encoding === 'base64' ? 'Mengunggah' : 'Menyimpan'} file "${filePath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'upload_chunk') {
      const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
      const chunkIndex = Number(body.chunkIndex);
      const totalChunks = Number(body.totalChunks);
      const chunkContent = typeof body.content === 'string' ? body.content : '';
      if (!filePath || !uploadId) {
        return NextResponse.json({ error: 'Path dan ID unggahan wajib diisi.' }, { status: 400 });
      }
      const chunkBuf = Buffer.from(chunkContent, 'base64');
      appendUploadChunk(id, uploadId, chunkIndex, totalChunks, chunkBuf);
      if (chunkIndex === totalChunks - 1) {
        const sizeBytes = finalizeChunkedUpload(id, filePath, uploadId, totalChunks);
        emitFilesChanged(id);
        await recordAuditLog({
          serverId: id,
          serverName: access.server.name,
          actorId: access.user.id,
          actorEmail: access.user.email,
          actorName: access.user.name,
          category: 'files',
          action: body.isTextSave ? 'file.write' : 'file.upload',
          detail: `${body.isTextSave ? 'Menyimpan' : 'Mengunggah'} file "${filePath}" (${sizeBytes} byte)`,
          ip,
        });
        return NextResponse.json({ ok: true, completed: true, sizeBytes });
      }
      return NextResponse.json({ ok: true, completed: false, chunkIndex });
    }

    if (action === 'delete') {
      deleteServerEntry(id, filePath);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.delete',
        detail: `Menghapus "${filePath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'create') {
      const entryType = body.entryType === 'directory' ? 'directory' : 'file';
      createServerEntry(id, filePath, entryType);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.create',
        detail: `Membuat ${entryType === 'directory' ? 'folder' : 'file'} "${filePath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'duplicate') {
      const duplicatedPath = duplicateServerEntry(id, filePath);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.duplicate',
        detail: `Menduplikasi "${filePath}" menjadi "${duplicatedPath}"`,
        ip,
      });
      return NextResponse.json({ ok: true, duplicatedPath });
    }

    if (action === 'rename') {
      renameServerEntry(id, filePath, newPath);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.rename',
        detail: `Mengganti nama "${filePath}" -> "${newPath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'extract') {
      extractZipFile(id, filePath);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.extract',
        detail: `Mengekstrak arsip ZIP "${filePath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'move') {
      moveServerEntry(id, filePath, newPath);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.move',
        detail: `Memindahkan "${filePath}" -> "${newPath}"`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'archive') {
      const targetPaths = Array.isArray(body.paths)
        ? pathsList
        : filePath
        ? [filePath]
        : [];
      const archivePath = archiveServerEntries(id, targetPaths, currentDir);
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.archive',
        detail: `Mengarsipkan ${targetPaths.length} item ke "${archivePath}"`,
        ip,
      });
      return NextResponse.json({ ok: true, archivePath });
    }

    if (action === 'moveMany') {
      if (pathsList.length === 0) {
        return NextResponse.json({ error: 'Tidak ada item yang dipilih.' }, { status: 400 });
      }
      const cleanDir = targetDir.replace(/^\/+|\/+$/g, '');
      for (const itemPath of pathsList) {
        const baseName = itemPath.split('/').pop() || itemPath;
        const destPath = cleanDir ? `${cleanDir}/${baseName}` : baseName;
        moveServerEntry(id, itemPath, destPath);
      }
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.move_many',
        detail: `Memindahkan ${pathsList.length} item ke /${cleanDir}`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'deleteMany') {
      if (pathsList.length === 0) {
        return NextResponse.json({ error: 'Tidak ada item yang dipilih.' }, { status: 400 });
      }
      for (const itemPath of pathsList) {
        deleteServerEntry(id, itemPath);
      }
      emitFilesChanged(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: 'file.delete_many',
        detail: `Menghapus ${pathsList.length} item secara massal`,
        ip,
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Aksi file tidak valid.' }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memproses file.';
    if (
      /anti-abuse|diblokir|crypto-min|ddos|flood|fork bomb|reverse shell|metadata|zip bomb|dilarang/i.test(
        message
      )
    ) {
      recordAbuseIncident({
        serverId: id,
        serverName: access.server.name,
        category: 'ddos_tool',
        detail: message.slice(0, 180),
        timestamp: new Date().toISOString(),
        autoSuspended: false,
      });
      emitDomainChanged({ scope: 'admin', domain: 'abuse' });
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'security',
        action: 'abuse.file_blocked',
        detail: message.slice(0, 220),
        ip: getClientIp(req),
      });
      return NextResponse.json({ error: message }, { status: 403 });
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'files.write', 'files:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const { searchParams } = new URL(req.url);
    const targetPath = searchParams.get('path') || '';
    deleteServerEntry(id, targetPath);
    emitFilesChanged(id);
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'files',
      action: 'file.delete',
      detail: `Menghapus "${targetPath}"`,
      ip: getClientIp(req),
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus target.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
