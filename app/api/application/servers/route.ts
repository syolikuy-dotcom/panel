import { NextRequest, NextResponse } from 'next/server';
import {
  createServerRecord,
  getUserById,
  listAllServers,
  listAllUsers,
  recordAuditLog,
} from '@/lib/db';
import { requireApplicationAuth } from '@/lib/guards';
import { getHostInfo, getServerMetrics } from '@/lib/processes';
import { getClientIp } from '@/lib/rate-limit';
import {
  getDefaultCpuPercent,
  getDefaultMemoryMb,
  getEffectiveMinCpuPercent,
  getEffectiveMinMemoryMb,
  getPerServerMaxCpuPercent,
  getPerServerMaxMemoryMb,
} from '@/lib/resource-limits';
import {
  allocateNextPort,
  parseSafeStartupCommand,
  validateServerName,
  validateServerPort,
} from '@/lib/security';
import type { ServerRuntime } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = requireApplicationAuth(req, 'servers', 'read');
  if (auth.error) return auth.error;

  const servers = listAllServers();
  const userMap = new Map(listAllUsers().map((u) => [u.id, u]));

  return NextResponse.json({
    object: 'list',
    data: servers.map((srv) => {
      const owner = userMap.get(srv.ownerId);
      return {
        object: 'server',
        attributes: {
          ...srv,
          ownerName: owner?.name || 'User Terhapus',
          ownerEmail: owner?.email || '—',
          metrics: getServerMetrics(srv.id),
        },
      };
    }),
  });
}

export async function POST(req: NextRequest) {
  const auth = requireApplicationAuth(req, 'servers', 'write');
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    const ownerId =
      typeof body.ownerId === 'string' && body.ownerId.trim()
        ? body.ownerId.trim()
        : auth.user.id;
    const owner = getUserById(ownerId);
    if (!owner) {
      return NextResponse.json({ error: 'User pemilik server tidak ditemukan.' }, { status: 404 });
    }

    const name = validateServerName(typeof body.name === 'string' ? body.name : '');
    const runtime: ServerRuntime = body.runtime === 'python' ? 'python' : 'nodejs';
    const defaultCommand = runtime === 'nodejs' ? 'node index.js' : 'python3 -u main.py';
    const startupCommand = (
      typeof body.startupCommand === 'string' && body.startupCommand.trim()
        ? body.startupCommand
        : defaultCommand
    ).trim();
    parseSafeStartupCommand(startupCommand, runtime);

    const host = getHostInfo();
    const minContainerFloor = host.totalMemoryMb > 0 && host.totalMemoryMb < 1024 ? 256 : 512;
    if (host.availableMemoryMb < minContainerFloor || host.availableCpuPercent < 10) {
      return NextResponse.json(
        { error: 'Kapasitas RAM atau CPU host sudah mencukupi batas alokasi.' },
        { status: 400 }
      );
    }

    const perServerMaxMem = getPerServerMaxMemoryMb(host);
    const perServerMaxCpu = getPerServerMaxCpuPercent(host);
    const effectiveMaxMem = Math.min(host.availableMemoryMb, perServerMaxMem);
    const effectiveMaxCpu = Math.min(host.availableCpuPercent, perServerMaxCpu);

    const requestedMem = Number(body.memoryLimitMb);
    const requestedCpu = Number(body.cpuLimitPercent);
    const memoryLimitMb = Math.min(
      effectiveMaxMem,
      Math.max(
        getEffectiveMinMemoryMb(effectiveMaxMem),
        Number.isFinite(requestedMem) && requestedMem > 0
          ? requestedMem
          : getDefaultMemoryMb(host)
      )
    );
    const cpuLimitPercent = Math.min(
      effectiveMaxCpu,
      Math.max(
        getEffectiveMinCpuPercent(effectiveMaxCpu),
        Number.isFinite(requestedCpu) && requestedCpu > 0
          ? requestedCpu
          : getDefaultCpuPercent(host)
      )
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

    const created = await createServerRecord({
      ownerId: owner.id,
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
      serverId: created.id,
      serverName: created.name,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'api',
      action: 'plta.server.create',
      detail: `Membuat server ${created.name} (pemilik ${owner.email}, port :${port}) via Application API`,
      ip: getClientIp(req),
    });

    return NextResponse.json(
      {
        object: 'server',
        attributes: {
          ...created,
          ownerName: owner.name,
          ownerEmail: owner.email,
          metrics: getServerMetrics(created.id),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat server via Application API.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
