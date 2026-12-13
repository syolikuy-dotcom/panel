import { NextRequest, NextResponse } from 'next/server';
import { toPublicUser } from '@/lib/auth';
import {
  getEffectiveServerAccess,
  getServerById,
  getUserById,
  listAllServers,
  listAllUsers,
  listServersForUser,
} from '@/lib/db';
import { getHostInfo, getServerMetrics } from '@/lib/processes';
import {
  refreshChatPresence,
  registerChatConnection,
  unregisterChatConnection,
} from '@/lib/chat-presence';
import {
  subscribeChatEvents,
  subscribeDomainChanged,
  subscribeFilesChanged,
  subscribeWorkspaceEvents,
} from '@/lib/events';
import { requireAuth } from '@/lib/guards';
import { ensureSchedulerStarted } from '@/lib/scheduler';
import type {
  AdminServerSummary,
  AdminUserSummary,
  ServerWithMetrics,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  ensureSchedulerStarted();

  const scope = req.nextUrl.searchParams.get('scope') === 'admin' ? 'admin' : 'workspace';
  if (scope === 'admin' && auth.user.role !== 'admin') {
    return NextResponse.json(
      { error: 'Akses ditolak. Diperlukan hak akses administrator.' },
      { status: 403 }
    );
  }

  const userId = auth.user.id;
  const expectedTokenVersion = auth.user.tokenVersion ?? 1;
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let unsubscribeFiles: (() => void) | null = null;
  let unsubscribeDomain: (() => void) | null = null;
  let unsubscribeChat: (() => void) | null = null;
  let metricsTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (scope === 'workspace') {
      unregisterChatConnection(userId);
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (unsubscribeFiles) {
      unsubscribeFiles();
      unsubscribeFiles = null;
    }
    if (unsubscribeDomain) {
      unsubscribeDomain();
      unsubscribeDomain = null;
    }
    if (unsubscribeChat) {
      unsubscribeChat();
      unsubscribeChat = null;
    }
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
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

      if (scope === 'workspace') {
        registerChatConnection({
          id: auth.user.id,
          name: auth.user.name,
          role: auth.user.role,
        });
      }

      const pushSnapshot = () => {
        if (closed) return;
        const freshUser = getUserById(userId);
        if (!freshUser || (freshUser.tokenVersion ?? 1) !== expectedTokenVersion) {
          sendEvent('auth-error', { status: 401, error: 'Sesi tidak lagi valid.' });
          cleanup();
          try {
            controller.close();
          } catch {
          }
          return;
        }
        if (freshUser.suspended) {
          sendEvent('auth-error', {
            status: 403,
            error: `Akun Anda telah disuspend oleh administrator${
              freshUser.suspendedReason ? `: ${freshUser.suspendedReason}` : '.'
            }`,
          });
          cleanup();
          try {
            controller.close();
          } catch {
          }
          return;
        }

        if (scope === 'admin' && freshUser.role !== 'admin') {
          sendEvent('auth-error', {
            status: 403,
            error: 'Akses ditolak. Diperlukan hak akses administrator.',
          });
          cleanup();
          try {
            controller.close();
          } catch {
          }
          return;
        }

        const host = getHostInfo();

        if (scope === 'admin') {
          const users = listAllUsers();
          const allServers = listAllServers();
          const serverCountMap = new Map<string, number>();
          const userMap = new Map(users.map((u) => [u.id, u]));

          for (const srv of allServers) {
            serverCountMap.set(srv.ownerId, (serverCountMap.get(srv.ownerId) || 0) + 1);
          }

          const adminUsers: AdminUserSummary[] = users.map((u) => ({
            ...toPublicUser(u),
            serverCount: serverCountMap.get(u.id) || 0,
          }));

          const adminServers: AdminServerSummary[] = allServers.map((srv) => {
            const owner = userMap.get(srv.ownerId);
            return {
              ...srv,
              metrics: getServerMetrics(srv.id),
              ownerName: owner?.name || 'User Terhapus',
              ownerEmail: owner?.email || '—',
            };
          });

          sendEvent('snapshot', {
            user: toPublicUser(freshUser),
            users: adminUsers,
            servers: adminServers,
            host,
          });
          return;
        }

        refreshChatPresence({
          id: freshUser.id,
          name: freshUser.name,
          role: freshUser.role,
        });

        const users = listAllUsers();
        const userMap = new Map(users.map((u) => [u.id, u]));
        const userServers = listServersForUser(freshUser.id, freshUser.role);
        const enrichedServers: ServerWithMetrics[] = userServers.map((srv) => {
          const effective = getEffectiveServerAccess(freshUser, srv);
          return {
            ...srv,
            metrics: getServerMetrics(srv.id),
            accessRole: effective.accessRole,
            permissions: effective.permissions,
            ownerName: userMap.get(srv.ownerId)?.name,
          };
        });

        sendEvent('snapshot', {
          user: toPublicUser(freshUser),
          servers: enrichedServers,
          host,
        });
      };

      sendRaw('retry: 1000\n: connected\n\n');
      pushSnapshot();

      unsubscribe = subscribeWorkspaceEvents(() => {
        if (closed || debounceTimer) return;
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          pushSnapshot();
        }, 40);
      });

      if (scope === 'workspace') {
        unsubscribeFiles = subscribeFilesChanged((changedServerId) => {
          if (closed) return;
          const freshUser = getUserById(userId);
          if (!freshUser || freshUser.suspended) return;
          const srv = getServerById(changedServerId);
          if (!srv) return;
          if (getEffectiveServerAccess(freshUser, srv).allowed) {
            sendEvent('files-changed', { serverId: changedServerId });
          }
        });

        unsubscribeChat = subscribeChatEvents((chatEvent) => {
          if (closed) return;
          sendEvent('chat', chatEvent);
        });
      }

      unsubscribeDomain = subscribeDomainChanged((detail) => {
        if (closed) return;
        const freshUser = getUserById(userId);
        if (!freshUser || freshUser.suspended) return;

        if (scope === 'admin') {
          if (freshUser.role !== 'admin') return;
          if (detail.scope === 'admin' || detail.scope === 'security') {
            sendEvent('domain-changed', {
              domain: detail.domain,
              serverId: detail.serverId,
            });
          }
          return;
        }

        if (detail.scope === 'security') {
          sendEvent('domain-changed', { domain: detail.domain });
          return;
        }

        if (detail.scope === 'server' && detail.serverId) {
          const srv = getServerById(detail.serverId);
          if (!srv) return;
          if (getEffectiveServerAccess(freshUser, srv).allowed) {
            sendEvent('domain-changed', {
              serverId: detail.serverId,
              domain: detail.domain,
            });
          }
        }
      });

      metricsTimer = setInterval(() => {
        pushSnapshot();
      }, 1500);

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
