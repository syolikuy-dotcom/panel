import { NextRequest, NextResponse } from 'next/server';
import { getHostInfo, getServerMetrics } from '@/lib/processes';
import { listAllServers } from '@/lib/db';
import { requireApplicationAuth } from '@/lib/guards';

export async function GET(req: NextRequest) {
  const auth = requireApplicationAuth(req, 'nodes', 'read');
  if (auth.error) return auth.error;

  const host = getHostInfo();
  const servers = listAllServers();
  const allocations = servers.map((srv) => ({
    serverId: srv.id,
    serverName: srv.name,
    ownerId: srv.ownerId,
    ip: host.primaryIp || '0.0.0.0',
    port: srv.port,
    runtime: srv.runtime,
    memoryLimitMb: srv.memoryLimitMb,
    cpuLimitPercent: srv.cpuLimitPercent,
    suspended: Boolean(srv.suspended),
    status: getServerMetrics(srv.id).status,
  }));

  return NextResponse.json({
    object: 'node',
    attributes: {
      id: 'node_local_primary',
      name: host.hostname || 'wanspace-primary-node',
      fqdn: host.primaryIp || '127.0.0.1',
      os: host.osDistro,
      kernel: host.kernel,
      arch: host.arch,
      cpu: {
        model: host.cpuModel,
        cores: host.cpuCores,
        usagePercent: host.hostCpuPercent,
        loadAvg: host.loadAvg,
        allocatedPercent: host.totalAllocatedCpuPercent,
        availablePercent: host.availableCpuPercent,
      },
      memory: {
        totalMb: host.totalMemoryMb,
        usedMb: host.usedMemoryMb,
        freeMb: host.freeMemoryMb,
        allocatedMb: host.totalAllocatedMemoryMb,
        availableMb: host.availableMemoryMb,
      },
      swap: {
        totalMb: host.swapTotalMb,
        usedMb: host.swapUsedMb,
        freeMb: host.swapFreeMb,
      },
      disk: {
        totalGb: host.diskTotalGb,
        usedGb: host.diskUsedGb,
        freeGb: host.diskFreeGb,
      },
      runtimes: {
        nodeVersion: host.nodeVersion,
        npmVersion: host.npmVersion,
        pythonVersion: host.pythonVersion,
        pipVersion: host.pipVersion,
      },
      uptimeSeconds: host.uptimeSeconds,
      servers: {
        total: host.totalServersCount,
        active: host.activeServersCount,
      },
    },
    allocations,
  });
}
