import { NextRequest, NextResponse } from 'next/server';
import { getEffectiveServerAccess, getUserById, listServersForUser } from '@/lib/db';
import { requireAuth } from '@/lib/guards';
import { getHostInfo, getServerMetrics } from '@/lib/processes';

export async function GET(req: NextRequest) {
  const auth = requireAuth(req, 'servers:read');
  if (auth.error) return auth.error;

  const host = getHostInfo();
  const servers = listServersForUser(auth.user.id, auth.user.role);

  return NextResponse.json({
    object: 'list',
    data: servers.map((srv) => {
      const effective = getEffectiveServerAccess(auth.user, srv);
      const owner = getUserById(srv.ownerId);
      const metrics = getServerMetrics(srv.id);
      return {
        object: 'server',
        attributes: {
          identifier: srv.id,
          name: srv.name,
          description: srv.description,
          runtime: srv.runtime,
          invocation: srv.startupCommand,
          suspended: Boolean(srv.suspended),
          suspendedReason: srv.suspendedReason ?? null,
          server_owner: srv.ownerId === auth.user.id,
          ownerName: owner?.name || 'Pemilik',
          limits: {
            memory: srv.memoryLimitMb,
            cpu: srv.cpuLimitPercent,
          },
          allocation: {
            ip: host.primaryIp || '127.0.0.1',
            port: srv.port,
          },
          permissions: effective.permissions,
          status: metrics.status,
          metrics,
        },
      };
    }),
  });
}
