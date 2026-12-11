import { NextRequest, NextResponse } from 'next/server';
import {
  deleteServerRecord,
  getUserById,
  listAllServers,
  recordAuditLog,
  updateServerRecord,
} from '@/lib/db';
import { emitDomainChanged, emitFilesChanged } from '@/lib/events';
import { updateServerDotEnvPort } from '@/lib/files';
import {
  cleanupDeletedServerProcess,
  clearServerAbuseStrikes,
  getHostInfo,
  getServerMetrics,
  stopServerProcess,
} from '@/lib/processes';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';
import {
  parseSafeStartupCommand,
  validateServerName,
  validateServerPort,
} from '@/lib/security';
import {
  getAvailableCpuPercent,
  getAvailableMemoryMb,
  getEffectiveMinCpuPercent,
  getEffectiveMinMemoryMb,
  getPerServerMaxCpuPercent,
  getPerServerMaxMemoryMb,
} from '@/lib/resource-limits';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, undefined, 'servers:read');
  if (access.error) return access.error;

  const owner = getUserById(access.server.ownerId);

  return NextResponse.json({
    server: {
      ...access.server,
      metrics: getServerMetrics(id),
      accessRole: access.accessRole,
      permissions: access.permissions,
      ownerName: owner?.name || 'Pemilik',
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'settings.manage', 'servers:write');
  if (access.error) return access.error;

  try {
    const body = unwrapTransportBody(await req.json());

    const host = getHostInfo();
    const currentMetrics = getServerMetrics(id);
    const isServerActive =
      currentMetrics.status === 'running' ||
      currentMetrics.status === 'starting' ||
      currentMetrics.status === 'stopping' ||
      currentMetrics.status === 'installing';
    const perServerMaxMem = getPerServerMaxMemoryMb(host);
    const perServerMaxCpu = getPerServerMaxCpuPercent(host);
    const maxMemoryForServer = Math.max(
      access.server.memoryLimitMb,
      Math.min(
        perServerMaxMem,
        getAvailableMemoryMb(host, isServerActive ? access.server.memoryLimitMb : 0)
      )
    );
    const maxCpuForServer = Math.max(
      access.server.cpuLimitPercent,
      Math.min(
        perServerMaxCpu,
        getAvailableCpuPercent(host, isServerActive ? access.server.cpuLimitPercent : 0)
      )
    );

    const patch: Parameters<typeof updateServerRecord>[1] = {};
    const changedLabels: string[] = [];
    const actor = access.user;

    const isSuspendRequest =
      body.action === 'suspend' ||
      body.action === 'unsuspend' ||
      body.suspended !== undefined;

    if (isSuspendRequest) {
      if (actor.role !== 'admin') {
        return NextResponse.json(
          { error: 'Hanya administrator yang dapat men-suspend atau mengaktifkan kembali server.' },
          { status: 403 }
        );
      }
      const nextSuspended =
        body.action === 'suspend'
          ? true
          : body.action === 'unsuspend'
          ? false
          : Boolean(body.suspended);
      if (nextSuspended) {
        await stopServerProcess(id, true);
        patch.suspended = true;
        patch.suspendedReason =
          typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim().slice(0, 200)
            : typeof body.suspendedReason === 'string' && body.suspendedReason.trim()
            ? body.suspendedReason.trim().slice(0, 200)
            : 'Disuspend oleh administrator';
        patch.suspendedAt = new Date().toISOString();
        changedLabels.push('suspend server');
      } else {
        patch.suspended = false;
        patch.suspendedReason = null;
        patch.suspendedAt = null;
        clearServerAbuseStrikes(id);
        emitDomainChanged({ scope: 'admin', domain: 'abuse' });
        changedLabels.push('unsuspend server');
      }

      const updated = await updateServerRecord(id, patch);
      await recordAuditLog({
        serverId: id,
        serverName: updated.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'admin',
        action: nextSuspended ? 'server.suspend' : 'server.unsuspend',
        detail: nextSuspended
          ? `Men-suspend server "${updated.name}" (${updated.suspendedReason})`
          : `Mencabut suspend server "${updated.name}"`,
        ip: getClientIp(req),
      });

      const owner = getUserById(updated.ownerId);
      return NextResponse.json({
        server: {
          ...updated,
          metrics: getServerMetrics(id),
          accessRole: access.accessRole,
          permissions: access.permissions,
          ownerName: owner?.name || 'Pemilik',
        },
      });
    }

    const suspendedErr = ensureServerNotSuspended(access.server);
    if (suspendedErr) return suspendedErr;

    if (body.ownerId !== undefined) {
      if (actor.role !== 'admin') {
        return NextResponse.json(
          { error: 'Hanya administrator yang dapat memindahkan kepemilikan server.' },
          { status: 403 }
        );
      }
      if (typeof body.ownerId !== 'string') {
        return NextResponse.json({ error: 'User pemilik baru tidak valid.' }, { status: 400 });
      }
      const targetUser = getUserById(body.ownerId.trim());
      if (!targetUser) {
        return NextResponse.json({ error: 'User pemilik baru tidak ditemukan.' }, { status: 400 });
      }
      if (targetUser.suspended) {
        return NextResponse.json(
          { error: 'Tidak dapat memindahkan kepemilikan ke akun yang sedang disuspend.' },
          { status: 400 }
        );
      }
      patch.ownerId = targetUser.id;
      changedLabels.push(`pemilik -> ${targetUser.email}`);
    }
    if (body.name !== undefined) {
      if (typeof body.name !== 'string') {
        return NextResponse.json({ error: 'Nama server harus berupa teks.' }, { status: 400 });
      }
      patch.name = validateServerName(body.name);
      if (patch.name !== access.server.name) changedLabels.push('nama');
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') {
        return NextResponse.json({ error: 'Deskripsi harus berupa teks.' }, { status: 400 });
      }
      patch.description = body.description.trim().slice(0, 160);
      if (patch.description !== access.server.description) changedLabels.push('deskripsi');
    }
    if (body.startupCommand !== undefined) {
      if (typeof body.startupCommand !== 'string') {
        return NextResponse.json({ error: 'Startup command harus berupa teks.' }, { status: 400 });
      }
      parseSafeStartupCommand(body.startupCommand, access.server.runtime);
      patch.startupCommand = body.startupCommand.trim();
      if (patch.startupCommand !== access.server.startupCommand) changedLabels.push('startup command');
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
      const nextPort = validateServerPort(body.port, usedPorts);
      if (nextPort !== access.server.port) {
        if (actor.role !== 'admin') {
          return NextResponse.json(
            { error: 'Anda tidak memiliki izin untuk mengubah port server.' },
            { status: 403 }
          );
        }
        patch.port = nextPort;
        changedLabels.push(`port :${nextPort}`);
      }
    } else if (body.port !== undefined && body.port !== null && typeof body.port !== 'number' && typeof body.port !== 'string') {
      return NextResponse.json({ error: 'Port server tidak valid.' }, { status: 400 });
    }
    if (body.memoryLimitMb !== undefined) {
      const requestedMem = Number(body.memoryLimitMb);
      if (Number.isFinite(requestedMem) && requestedMem !== access.server.memoryLimitMb) {
        if (requestedMem > maxMemoryForServer) {
          return NextResponse.json(
            { error: `Alokasi memori melebihi batas per server atau sisa kapasitas host (${maxMemoryForServer} MB).` },
            { status: 400 }
          );
        }
        const minMemForServer = getEffectiveMinMemoryMb(maxMemoryForServer);
        patch.memoryLimitMb = Math.min(
          maxMemoryForServer,
          Math.max(minMemForServer, requestedMem || access.server.memoryLimitMb)
        );
        changedLabels.push(`RAM ${patch.memoryLimitMb} MB`);
      }
    }
    if (body.cpuLimitPercent !== undefined) {
      const requestedCpu = Number(body.cpuLimitPercent);
      if (Number.isFinite(requestedCpu) && requestedCpu !== access.server.cpuLimitPercent) {
        if (requestedCpu > maxCpuForServer) {
          return NextResponse.json(
            { error: `Batas CPU melebihi batas per server atau sisa kapasitas host (${maxCpuForServer}%).` },
            { status: 400 }
          );
        }
        const minCpuForServer = getEffectiveMinCpuPercent(maxCpuForServer);
        patch.cpuLimitPercent = Math.min(
          maxCpuForServer,
          Math.max(minCpuForServer, requestedCpu || access.server.cpuLimitPercent)
        );
        changedLabels.push(`CPU ${patch.cpuLimitPercent}%`);
      }
    }
    if (body.autoRestart !== undefined) {
      patch.autoRestart = Boolean(body.autoRestart);
      if (patch.autoRestart !== access.server.autoRestart) {
        changedLabels.push(`auto-restart ${patch.autoRestart ? 'aktif' : 'nonaktif'}`);
      }
    }

    const updated = await updateServerRecord(id, patch);
    if (patch.port !== undefined) {
      updateServerDotEnvPort(id, patch.port);
      emitFilesChanged(id);
    }

    if (changedLabels.length > 0) {
      await recordAuditLog({
        serverId: id,
        serverName: updated.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'settings',
        action: 'server.update',
        detail: `Memperbarui konfigurasi: ${changedLabels.join(', ')}`,
        ip: getClientIp(req),
      });
    }

    const owner = getUserById(updated.ownerId);

    return NextResponse.json({
      server: {
        ...updated,
        metrics: getServerMetrics(id),
        accessRole: access.accessRole,
        permissions: access.permissions,
        ownerName: owner?.name || 'Pemilik',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui server.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

async function handleDeleteServer(
  req: NextRequest,
  id: string
) {
  const access = requireServerAccess(req, id, undefined, 'servers:write');
  if (access.error) return access.error;

  if (access.user.role !== 'admin' && access.server.ownerId !== access.user.id) {
    return NextResponse.json(
      { error: 'Hanya pemilik server atau administrator yang dapat menghapus server.' },
      { status: 403 }
    );
  }

  await stopServerProcess(id, true);
  await deleteServerRecord(id);
  cleanupDeletedServerProcess(id);
  await recordAuditLog({
    serverId: id,
    serverName: access.server.name,
    actorId: access.user.id,
    actorEmail: access.user.email,
    actorName: access.user.name,
    category: 'settings',
    action: 'server.delete',
    detail: `Menghapus server "${access.server.name}" (port :${access.server.port})`,
    ip: getClientIp(req),
  });

  return NextResponse.json({ ok: true });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const body = unwrapTransportBody(await req.json());
    if (body.action === 'delete') {
      return await handleDeleteServer(req, id);
    }
    return NextResponse.json({ error: 'Aksi server tidak valid.' }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Payload tidak valid.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleDeleteServer(req, id);
}
