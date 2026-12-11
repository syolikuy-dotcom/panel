import { NextRequest, NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/db';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import { sendCommandToServer } from '@/lib/processes';
import { getClientIp } from '@/lib/rate-limit';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'console.write', 'servers:write');
  if (access.error) return access.error;

  const suspendedErr = ensureServerNotSuspended(access.server);
  if (suspendedErr) return suspendedErr;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body.command !== 'string') {
      return NextResponse.json({ error: 'Field command wajib berupa teks.' }, { status: 400 });
    }

    const result = await sendCommandToServer(id, body.command);
    const trimmed = body.command.trim();
    if (trimmed) {
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'console',
        action: 'pltc.console.command',
        detail: `Mengirim input via Client API: ${trimmed.slice(0, 60)}`,
        ip: getClientIp(req),
      });
    }

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mengirim perintah.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
