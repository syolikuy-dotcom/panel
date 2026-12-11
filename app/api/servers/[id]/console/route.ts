import { NextRequest, NextResponse } from 'next/server';
import {
  getEffectiveServerAccess,
  getServerById,
  getUserById,
  listUserApiKeys,
  recordAuditLog,
} from '@/lib/db';
import {
  clearConsoleHistory,
  getConsoleHistory,
  getServerMetrics,
  sendCommandToServer,
  subscribeConsole,
} from '@/lib/processes';
import { ensureServerNotSuspended, requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'console.read', 'servers:read');
  if (access.error) return access.error;

  const userId = access.user.id;
  const expectedTokenVersion = access.user.tokenVersion ?? 1;
  const authMethod = access.authMethod;
  const apiKeyId = access.apiKeyId;
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let metricsTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
  };

  const stream = new ReadableStream({
    start(controller) {
      if (req.signal.aborted) {
        cleanup();
        try {
          controller.close();
        } catch {

        }
        return;
      }

      const sendRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const sendEvent = (event: string, data: unknown) => {
        sendRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      sendRaw(`retry: 1000\n: connected\n: ${' '.repeat(2048)}\n\n`);
      sendEvent('history', getConsoleHistory(id));
      sendEvent('metrics', getServerMetrics(id));

      unsubscribe = subscribeConsole(
        id,
        (line) => sendEvent('log', line),
        (metrics) => sendEvent('metrics', metrics),
        () => sendEvent('clear', { clearedAt: Date.now() })
      );

      let tickCount = 0;
      metricsTimer = setInterval(() => {
        if (closed) return;
        tickCount += 1;
        if (tickCount % 2 === 0) {
          const freshUser = getUserById(userId);
          if (
            !freshUser ||
            freshUser.suspended ||
            (authMethod === 'session' && (freshUser.tokenVersion ?? 1) !== expectedTokenVersion) ||
            (authMethod === 'api_key' &&
              apiKeyId &&
              !listUserApiKeys(userId).some((k) => k.id === apiKeyId))
          ) {
            sendEvent('auth-error', { status: 401, error: 'Sesi atau akses terminal dicabut.' });
            cleanup();
            try {
              controller.close();
            } catch {
            }
            return;
          }
          const freshServer = getServerById(id);
          if (!freshServer) {
            sendEvent('auth-error', { status: 404, error: 'Server telah dihapus.' });
            cleanup();
            try {
              controller.close();
            } catch {
            }
            return;
          }
          const eff = getEffectiveServerAccess(freshUser, freshServer);
          if (!eff.allowed || !eff.permissions.includes('console.read')) {
            sendEvent('auth-error', { status: 403, error: 'Izin akses terminal dicabut.' });
            cleanup();
            try {
              controller.close();
            } catch {
            }
            return;
          }
        }
        if (tickCount % 30 === 0) {
          sendRaw(': ping\n\n');
        }
        sendEvent('metrics', getServerMetrics(id));
      }, 500);

      req.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
        }
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    },
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'console.write', 'servers:write');
  if (access.error) return access.error;

  try {
    const body = unwrapTransportBody(await req.json());
    if (body.action === 'clear') {
      clearConsoleHistory(id);
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'console',
        action: 'console.clear',
        detail: 'Membersihkan riwayat log terminal',
        ip: getClientIp(req),
      });
      return NextResponse.json({ ok: true });
    }

    if (typeof body.command !== 'string') {
      return NextResponse.json({ error: 'Perintah harus berupa teks.' }, { status: 400 });
    }

    const suspendedErr = ensureServerNotSuspended(access.server);
    if (suspendedErr) return suspendedErr;

    const result = await sendCommandToServer(id, body.command);
    const trimmedCmd = body.command.trim();
    if (trimmedCmd.length > 0) {
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'console',
        action: 'console.command',
        detail: `Mengirim input stdin: ${trimmedCmd.slice(0, 60)}${trimmedCmd.length > 60 ? '...' : ''}`,
        ip: getClientIp(req),
      });
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mengirim perintah.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
