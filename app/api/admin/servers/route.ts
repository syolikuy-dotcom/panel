import { NextRequest, NextResponse } from 'next/server';
import { getServerById, listAllServers, listAllUsers, recordAuditLog } from '@/lib/db';
import { emitDomainChanged } from '@/lib/events';
import {
  clearServerAbuseStrikes,
  getHostInfo,
  getServerAbuseStrikeCount,
  getServerMetrics,
} from '@/lib/processes';
import { requireAdmin } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';
import type { AdminServerSummary } from '@/lib/types';

export async function GET(req: NextRequest) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  const users = listAllUsers();
  const userMap = new Map(users.map((u) => [u.id, u]));
  const servers = listAllServers();

  const enriched: AdminServerSummary[] = servers.map((srv) => {
    const owner = userMap.get(srv.ownerId);
    return {
      ...srv,
      metrics: getServerMetrics(srv.id),
      ownerName: owner?.name || 'User Terhapus',
      ownerEmail: owner?.email || '—',
      abuseStrikes: getServerAbuseStrikeCount(srv.id),
    };
  });

  return NextResponse.json({
    servers: enriched,
    host: getHostInfo(),
  });
}

export async function POST(req: NextRequest) {
  const adminCheck = requireAdmin(req);
  if (adminCheck.error) return adminCheck.error;

  try {
    const body = unwrapTransportBody(await req.json());
    if (body.action === 'clear_abuse_strikes' && typeof body.serverId === 'string') {
      const server = getServerById(body.serverId.trim());
      if (!server) {
        return NextResponse.json({ error: 'Server tidak ditemukan.' }, { status: 404 });
      }
      clearServerAbuseStrikes(server.id);
      emitDomainChanged({ scope: 'admin', domain: 'abuse' });
      await recordAuditLog({
        serverId: server.id,
        serverName: server.name,
        actorId: adminCheck.user.id,
        actorEmail: adminCheck.user.email,
        actorName: adminCheck.user.name,
        category: 'admin',
        action: 'admin.abuse.clear_strikes',
        detail: `Mereset strike Anti-Abuse untuk server "${server.name}"`,
        ip: getClientIp(req),
      });
      return NextResponse.json({ ok: true, abuseStrikes: 0 });
    }
    return NextResponse.json({ error: 'Aksi admin server tidak valid.' }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memproses permintaan admin server.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
