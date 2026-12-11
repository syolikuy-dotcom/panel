import { NextRequest, NextResponse } from 'next/server';
import {
  deleteServerRecord,
  getServerById,
  getUserById,
  listAllServers,
  recordAuditLog,
  updateServerRecord,
} from '@/lib/db';
import { emitDomainChanged, emitFilesChanged } from '@/lib/events';
import { updateServerDotEnvPort } from '@/lib/files';
import { requireApplicationAuth } from '@/lib/guards';
import {
  cleanupDeletedServerProcess,
  clearServerAbuseStrikes,
  getHostInfo,
  getServerMetrics,
  stopServerProcess,
} from '@/lib/processes';
import { getClientIp } from '@/lib/rate-limit';
import {
  getAvailableCpuPercent,
  getAvailableMemoryMb,
  getEffectiveMinCpuPercent,
  getEffectiveMinMemoryMb,
  getPerServerMaxCpuPercent,
  getPerServerMaxMemoryMb,
} from '@/lib/resource-limits';
import {
  parseSafeStartupCommand,
  validateServerName,
  validateServerPort,
} from '@/lib/security';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'servers', 'read');
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const server = getServerById(id);
  if (!server) {
    return NextResponse.json({ error: 'Server tidak ditemukan.' }, { status: 404 });
  }

  const owner = getUserById(server.ownerId);

  return NextResponse.json({
    object: 'server',
    attributes: {
      ...server,
      ownerName: owner?.name || 'User Terhapus',
      ownerEmail: owner?.email || '—',
      metrics: getServerMetrics(id),
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'servers', 'write');
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const server = getServerById(id);
  if (!server) {
    return NextResponse.json({ error: 'Server tidak ditemukan.' }, { status: 404 });
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    const patch: Parameters<typeof updateServerRecord>[1] = {};
    const changed: string[] = [];

    if (body.action === 'suspend' || body.suspended === true) {
      await stopServerProcess(id, true);
      patch.suspended = true;
      patch.suspendedReason =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 200)
          : typeof body.suspendedReason === 'string' && body.suspendedReason.trim()
          ? body.suspendedReason.trim().slice(0, 200)
          : 'Disuspend oleh administrator';
      patch.suspendedAt = new Date().toISOString();
      changed.push('suspend');
    } else if (body.action === 'unsuspend' || body.suspended === false) {
      patch.suspended = false;
      patch.suspendedReason = null;
      patch.suspendedAt = null;
      clearServerAbuseStrikes(id);
      emitDomainChanged({ scope: 'admin', domain: 'abuse' });
      changed.push('unsuspend');
    }

    if (body.ownerId !== undefined) {
      if (typeof body.ownerId !== 'string') {
        return NextResponse.json({ error: 'Pemilik tidak valid.' }, { status: 400 });
      }
      const nextOwner = getUserById(body.ownerId.trim());
      if (!nextOwner) {
        return NextResponse.json({ error: 'User pemilik baru tidak ditemukan.' }, { status: 404 });
      }
      if (nextOwner.suspended) {
        return NextResponse.json(
          { error: 'Tidak dapat memindahkan kepemilikan ke user yang sedang disuspend.' },
          { status: 400 }
        );
      }
      patch.ownerId = nextOwner.id;
      changed.push(`owner -> ${nextOwner.email}`);
    }

    if (body.name !== undefined && typeof body.name === 'string') {
      patch.name = validateServerName(body.name);
      changed.push('nama');
    }
    if (body.description !== undefined && typeof body.description === 'string') {
      patch.description = body.description.trim().slice(0, 160);
      changed.push('deskripsi');
    }
    if (body.startupCommand !== undefined && typeof body.startupCommand === 'string') {
      parseSafeStartupCommand(body.startupCommand, server.runtime);
      patch.startupCommand = body.startupCommand.trim();
      changed.push('startup');
    }

    if (
      body.port !== undefined &&
      body.port !== null &&
      (typeof body.port === 'number' || typeof body.port === 'string') &&
      String(body.port).trim() !== ''
    ) {
      const usedPorts = listAllServers()
        .filter((s) => s.id !== id)
        .map((s) => s.port);
      patch.port = validateServerPort(body.port, usedPorts);
      changed.push(`port :${patch.port}`);
    }

    const host = getHostInfo();
    const metrics = getServerMetrics(id);
    const isActive = ['running', 'starting', 'stopping', 'installing'].includes(metrics.status);

    if (body.memoryLimitMb !== undefined) {
      const reqMem = Number(body.memoryLimitMb);
      if (Number.isFinite(reqMem)) {
        const maxMem = Math.max(
          server.memoryLimitMb,
          Math.min(
            getPerServerMaxMemoryMb(host),
            getAvailableMemoryMb(host, isActive ? server.memoryLimitMb : 0)
          )
        );
        patch.memoryLimitMb = Math.min(
          maxMem,
          Math.max(getEffectiveMinMemoryMb(maxMem), reqMem)
        );
        changed.push(`RAM ${patch.memoryLimitMb} MB`);
      }
    }

    if (body.cpuLimitPercent !== undefined) {
      const reqCpu = Number(body.cpuLimitPercent);
      if (Number.isFinite(reqCpu)) {
        const maxCpu = Math.max(
          server.cpuLimitPercent,
          Math.min(
            getPerServerMaxCpuPercent(host),
            getAvailableCpuPercent(host, isActive ? server.cpuLimitPercent : 0)
          )
        );
        patch.cpuLimitPercent = Math.min(
          maxCpu,
          Math.max(getEffectiveMinCpuPercent(maxCpu), reqCpu)
        );
        changed.push(`CPU ${patch.cpuLimitPercent}%`);
      }
    }

    if (body.autoRestart !== undefined) {
      patch.autoRestart = Boolean(body.autoRestart);
      changed.push(`autoRestart=${patch.autoRestart}`);
    }

    const updated = await updateServerRecord(id, patch);
    if (patch.port !== undefined) {
      updateServerDotEnvPort(id, patch.port);
      emitFilesChanged(id);
    }

    await recordAuditLog({
      serverId: id,
      serverName: updated.name,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'api',
      action: 'plta.server.update',
      detail: `Memperbarui server ${updated.name}${changed.length ? ` (${changed.join(', ')})` : ''} via Application API`,
      ip: getClientIp(req),
    });

    const owner = getUserById(updated.ownerId);

    return NextResponse.json({
      object: 'server',
      attributes: {
        ...updated,
        ownerName: owner?.name || 'User Terhapus',
        ownerEmail: owner?.email || '—',
        metrics: getServerMetrics(id),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui server.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApplicationAuth(req, 'servers', 'write');
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const server = getServerById(id);
  if (!server) {
    return NextResponse.json({ error: 'Server tidak ditemukan.' }, { status: 404 });
  }

  await stopServerProcess(id, true);
  await deleteServerRecord(id);
  cleanupDeletedServerProcess(id);

  await recordAuditLog({
    serverId: id,
    serverName: server.name,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    actorName: auth.user.name,
    category: 'api',
    action: 'plta.server.delete',
    detail: `Menghapus server "${server.name}" via Application API`,
    ip: getClientIp(req),
  });

  return NextResponse.json({ ok: true });
}
