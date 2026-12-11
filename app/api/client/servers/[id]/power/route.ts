import { NextRequest, NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/db';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import {
  getServerMetrics,
  restartServerProcess,
  startServerProcess,
  stopServerProcess,
} from '@/lib/processes';
import { getClientIp } from '@/lib/rate-limit';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'power.control', 'servers:write');
  if (access.error) return access.error;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const signal =
      typeof body?.signal === 'string'
        ? body.signal
        : typeof body?.action === 'string'
        ? body.action
        : '';

    if (signal === 'start' || signal === 'restart') {
      const suspendedErr = ensureServerNotSuspended(access.server);
      if (suspendedErr) return suspendedErr;
    }

    switch (signal) {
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
        return NextResponse.json(
          { error: 'Signal power harus berupa start, stop, restart, atau kill.' },
          { status: 400 }
        );
    }

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'power',
      action: `pltc.power.${signal}`,
      detail: `Mengirim signal "${signal}" via Client API`,
      ip: getClientIp(req),
    });

    return NextResponse.json({
      object: 'stats',
      attributes: getServerMetrics(id),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menjalankan signal power.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
