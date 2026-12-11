import { NextRequest, NextResponse } from 'next/server';
import {
  createServerRecord,
  getEffectiveServerAccess,
  getUserById,
  listAllServers,
  listServersForUser,
  recordAuditLog,
} from '@/lib/db';
import { getHostInfo, getServerMetrics } from '@/lib/processes';
import { requireAuth } from '@/lib/guards';
import { ALL_SERVER_PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rate-limit';
import { ensureSchedulerStarted } from '@/lib/scheduler';
import { unwrapTransportBody } from '@/lib/transport';
import {
  allocateNextPort,
  parseSafeStartupCommand,
  validateServerName,
  validateServerPort,
} from '@/lib/security';
import {
  getDefaultCpuPercent,
  getDefaultMemoryMb,
  getEffectiveMinCpuPercent,
  getEffectiveMinMemoryMb,
  getPerServerMaxCpuPercent,
  getPerServerMaxMemoryMb,
} from '@/lib/resource-limits';
import type { ServerRuntime, ServerWithMetrics } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = requireAuth(req, 'servers:read');
  if (auth.error) return auth.error;

  ensureSchedulerStarted();

  const servers = listServersForUser(auth.user.id, auth.user.role);
  const enriched: ServerWithMetrics[] = servers.map((srv) => {
    const effective = getEffectiveServerAccess(auth.user, srv);
    const owner = getUserById(srv.ownerId);
    return {
      ...srv,
      metrics: getServerMetrics(srv.id),
      accessRole: effective.accessRole,
      permissions: effective.permissions,
      ownerName: owner?.name,
    };
  });

  return NextResponse.json({ servers: enriched });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req, 'servers:write');
  if (auth.error) return auth.error;

  ensureSchedulerStarted();

  try {
    const body = unwrapTransportBody(await req.json());

    let targetOwnerId = auth.user.id;
    if (body.ownerId !== undefined && body.ownerId !== null && body.ownerId !== '') {
      if (typeof body.ownerId !== 'string') {
        return NextResponse.json({ error: 'ID pemilik tidak valid.' }, { status: 400 });
      }
      const requestedOwnerId = body.ownerId.trim();
      if (requestedOwnerId !== '' && requestedOwnerId !== auth.user.id) {
        if (auth.user.role !== 'admin') {
          return NextResponse.json(
            { error: 'Hanya administrator yang dapat membuat server untuk user lain.' },
            { status: 403 }
          );
        }
        const ownerRecord = getUserById(requestedOwnerId);
        if (!ownerRecord) {
          return NextResponse.json(
            { error: 'User pemilik server tidak ditemukan.' },
            { status: 400 }
          );
        }
        if (ownerRecord.suspended) {
          return NextResponse.json(
            { error: 'Tidak dapat membuat server untuk akun yang sedang disuspend.' },
            { status: 400 }
          );
        }
        targetOwnerId = ownerRecord.id;
      }
    }

    const name = validateServerName(typeof body.name === 'string' ? body.name : '');
    const runtime: ServerRuntime = body.runtime === 'python' ? 'python' : 'nodejs';
    const defaultCommand = runtime === 'nodejs' ? 'node index.js' : 'python3 -u main.py';
    if (body.startupCommand !== undefined && typeof body.startupCommand !== 'string') {
      return NextResponse.json({ error: 'Startup command harus berupa teks.' }, { status: 400 });
    }
    const startupCommand = (typeof body.startupCommand === 'string' && body.startupCommand.trim()
      ? body.startupCommand
      : defaultCommand
    ).trim();
    parseSafeStartupCommand(startupCommand, runtime);

    const host = getHostInfo();
    const minContainerFloor = host.totalMemoryMb > 0 && host.totalMemoryMb < 1024 ? 256 : 512;
    if (host.availableMemoryMb < minContainerFloor) {
      return NextResponse.json(
        { error: `Sisa memori host sudah tidak mencukupi (minimal ${minContainerFloor} MB tersedia).` },
        { status: 400 }
      );
    }
    if (host.availableCpuPercent < 10) {
      return NextResponse.json(
        { error: 'Sisa batas CPU host sudah tidak mencukupi (minimal 10% tersedia).' },
        { status: 400 }
      );
    }

    const perServerMaxMem = getPerServerMaxMemoryMb(host);
    const perServerMaxCpu = getPerServerMaxCpuPercent(host);
    const effectiveMaxMem = Math.min(host.availableMemoryMb, perServerMaxMem);
    const effectiveMaxCpu = Math.min(host.availableCpuPercent, perServerMaxCpu);

    const defaultMemoryMb = getDefaultMemoryMb(host);
    const defaultCpuPercent = getDefaultCpuPercent(host);
    const requestedMem = Number(body.memoryLimitMb);
    const requestedCpu = Number(body.cpuLimitPercent);

    if (Number.isFinite(requestedMem) && requestedMem > host.availableMemoryMb) {
      return NextResponse.json(
        { error: `Alokasi memori melebihi sisa kapasitas host (${host.availableMemoryMb} MB tersedia).` },
        { status: 400 }
      );
    }
    if (Number.isFinite(requestedMem) && requestedMem > perServerMaxMem) {
      return NextResponse.json(
        { error: `Alokasi memori per server maksimal ${perServerMaxMem} MB agar resource host tetap merata.` },
        { status: 400 }
      );
    }
    if (Number.isFinite(requestedCpu) && requestedCpu > host.availableCpuPercent) {
      return NextResponse.json(
        { error: `Batas CPU melebihi sisa kapasitas host (${host.availableCpuPercent}% tersedia).` },
        { status: 400 }
      );
    }
    if (Number.isFinite(requestedCpu) && requestedCpu > perServerMaxCpu) {
      return NextResponse.json(
        { error: `Batas CPU per server maksimal ${perServerMaxCpu}% agar resource host tetap merata.` },
        { status: 400 }
      );
    }

    const minMemForServer = getEffectiveMinMemoryMb(effectiveMaxMem);
    const minCpuForServer = getEffectiveMinCpuPercent(effectiveMaxCpu);

    const memoryLimitMb = Math.min(
      effectiveMaxMem,
      Math.max(minMemForServer, Number.isFinite(requestedMem) && requestedMem > 0 ? requestedMem : defaultMemoryMb)
    );
    const cpuLimitPercent = Math.min(
      effectiveMaxCpu,
      Math.max(minCpuForServer, Number.isFinite(requestedCpu) && requestedCpu > 0 ? requestedCpu : defaultCpuPercent)
    );

    const usedPorts = listAllServers().map((s) => s.port);
    const hasCustomPort =
      body.port !== undefined &&
      body.port !== null &&
      (typeof body.port === 'number' || typeof body.port === 'string') &&
      String(body.port).trim() !== '';
    const port = hasCustomPort
      ? validateServerPort(body.port as number | string, usedPorts)
      : allocateNextPort(usedPorts);

    const server = await createServerRecord({
      ownerId: targetOwnerId,
      name,
      description: (typeof body.description === 'string' ? body.description : '').trim().slice(0, 160),
      runtime,
      startupCommand,
      port,
      memoryLimitMb,
      cpuLimitPercent,
      autoRestart: Boolean(body.autoRestart),
    });

    await recordAuditLog({
      serverId: server.id,
      serverName: server.name,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'settings',
      action: 'server.create',
      detail: `Membuat server ${runtime} pada port :${port} (${memoryLimitMb} MB RAM, ${cpuLimitPercent}% CPU)`,
      ip: getClientIp(req),
    });

    const owner = getUserById(targetOwnerId);

    return NextResponse.json(
      {
        server: {
          ...server,
          metrics: getServerMetrics(server.id),
          accessRole: targetOwnerId === auth.user.id ? 'owner' : 'admin',
          permissions: [...ALL_SERVER_PERMISSIONS],
          ownerName: owner?.name,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat server.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
