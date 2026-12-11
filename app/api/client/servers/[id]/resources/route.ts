import { NextRequest, NextResponse } from 'next/server';
import { requireServerAccess } from '@/lib/guards';
import { getServerMetrics } from '@/lib/processes';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'console.read', 'servers:read');
  if (access.error) return access.error;

  const metrics = getServerMetrics(id);

  return NextResponse.json({
    object: 'stats',
    attributes: {
      current_state: metrics.status,
      is_suspended: Boolean(access.server.suspended),
      suspended_reason: access.server.suspendedReason ?? null,
      resources: {
        memory_bytes: Math.round(metrics.memoryMb * 1024 * 1024),
        memory_limit_bytes: Math.round(access.server.memoryLimitMb * 1024 * 1024),
        cpu_absolute: metrics.cpuPercent,
        cpu_limit_percent: access.server.cpuLimitPercent,
        network_rx_bytes: metrics.networkRxBytesPerSec,
        network_tx_bytes: metrics.networkTxBytesPerSec,
        uptime: metrics.uptimeSeconds * 1000,
      },
      metrics,
    },
  });
}
