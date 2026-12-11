import { NextRequest, NextResponse } from 'next/server';
import { getUserById, listServerDatabases } from '@/lib/db';
import { requireServerAccess } from '@/lib/guards';
import { getHostInfo, getServerMetrics } from '@/lib/processes';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, undefined, 'servers:read');
  if (access.error) return access.error;

  const host = getHostInfo();
  const owner = getUserById(access.server.ownerId);
  const metrics = getServerMetrics(id);
  const databasesCount = listServerDatabases(id).length;

  return NextResponse.json({
    object: 'server',
    attributes: {
      identifier: access.server.id,
      name: access.server.name,
      description: access.server.description,
      runtime: access.server.runtime,
      invocation: access.server.startupCommand,
      autoRestart: access.server.autoRestart,
      suspended: Boolean(access.server.suspended),
      suspendedReason: access.server.suspendedReason ?? null,
      suspendedAt: access.server.suspendedAt ?? null,
      server_owner: access.server.ownerId === access.user.id,
      ownerName: owner?.name || 'Pemilik',
      limits: {
        memory: access.server.memoryLimitMb,
        cpu: access.server.cpuLimitPercent,
      },
      allocation: {
        ip: host.primaryIp || '127.0.0.1',
        port: access.server.port,
      },
      feature_limits: {
        databases: 8,
        backups: 10,
      },
      databasesCount,
      permissions: access.permissions,
      metrics,
    },
    meta: {
      is_server_owner: access.server.ownerId === access.user.id,
      user_permissions: access.permissions,
    },
  });
}
