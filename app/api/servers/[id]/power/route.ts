import { NextRequest, NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/db';
import {
  getServerMetrics,
  restartServerProcess,
  startServerProcess,
  stopServerProcess,
} from '@/lib/processes';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import {
  checkRateLimit,
  getClientIp,
  recordRateLimitAttempt,
} from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'power.control', 'servers:write');
  if (access.error) return access.error;

  try {
    const body = unwrapTransportBody(await req.json());
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    const powerKey = `power:${id}`;
    const powerLimit = checkRateLimit(powerKey, 20, 60 * 1000);
    if (!powerLimit.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak aksi power dalam 1 menit. Coba lagi dalam ${powerLimit.retryAfterSeconds} detik.`,
          metrics: getServerMetrics(id),
        },
        { status: 429, headers: { 'Retry-After': String(powerLimit.retryAfterSeconds) } }
      );
    }
    recordRateLimitAttempt(powerKey, 'power', 20, 60 * 1000, 60 * 1000);

    if (body.action === 'start' || body.action === 'restart') {
      const suspendedErr = ensureServerNotSuspended(access.server);
      if (suspendedErr) return suspendedErr;
    }

    const actionLabels: Record<string, string> = {
      start: 'Menjalankan proses server',
      stop: 'Menghentikan proses server (SIGTERM)',
      kill: 'Menghentikan paksa proses server (SIGKILL)',
      restart: 'Me-restart proses server',
    };

    switch (body.action) {
      case 'start':
        await startServerProcess(id);
        break;
      case 'stop':
        await stopServerProcess(id, false);
        break;
      case 'kill':
        await stopServerProcess(id, true);
        break;
      case 'restart':
        await restartServerProcess(id);
        break;
      default:
        return NextResponse.json({ error: 'Aksi power tidak valid.' }, { status: 400 });
    }

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'power',
      action: `power.${body.action}`,
      detail: actionLabels[body.action],
      ip: getClientIp(req),
    });

    return NextResponse.json({ metrics: getServerMetrics(id) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menjalankan aksi server.';
    return NextResponse.json({ error: message, metrics: getServerMetrics(id) }, { status: 400 });
  }
}
