'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight, Command as CommandIcon, Menu, Monitor, X } from 'lucide-react';
import { ApiError, apiFetch, buildAuthHeaders, setAuthToken } from '@/lib/api';
import { hasServerPermission } from '@/lib/permissions';
import CreateServerModal from './create-server-modal';
import CommandPalette from './command-palette';
import ProfileModal from './profile-modal';
import { WorkspaceBootSkeleton } from './skeletons';
import { connectSseStream } from '@/lib/sse';
import {
  ACCENT_PRESETS,
  saveAccentColor,
  saveThemeMode,
  useAccentColor,
  useThemeMode,
} from '@/lib/theme';
import { showErrorToast, showInfoToast } from '@/lib/alerts';
import {
  ZhIconActivity,
  ZhIconBrandLogo,
  ZhIconChart,
  ZhIconChat,
  ZhIconClock,
  ZhIconCrown,
  ZhIconFile,
  ZhIconGear,
  ZhIconLogout,
  ZhIconMoon,
  ZhIconOwnerBadge,
  ZhIconPlus,
  ZhIconSearch,
  ZhIconServer,
  ZhIconSun,
  ZhIconTerminal,
  ZhIconUsers,
} from './zhaher-icons';
import type { ChatRealtimeEvent } from '@/lib/events';
import type {
  HostInfo,
  PublicUser,
  ServerPermission,
  ServerRuntimeMetrics,
  ServerWithMetrics,
} from '@/lib/types';

export type ServerTab = 'console' | 'files' | 'schedules' | 'activity' | 'settings';

interface PanelContextValue {
  user: PublicUser;
  servers: ServerWithMetrics[];
  hostInfo: HostInfo | null;
  loadingData: boolean;
  lastHostSnapshotAt: number;
  filesVersionByServer: Record<string, number>;
  domainVersions: Record<string, number>;
  deletedServerIds: string[];
  unreadChatCount: number;
  clearUnreadChat: () => void;
  subscribeChatStream: (listener: (event: ChatRealtimeEvent) => void) => () => void;
  loadWorkspaceData: () => Promise<void>;
  refreshHostInfo: () => Promise<void>;
  openCreateModal: () => void;
  openCommandPalette: () => void;
  openProfileModal: () => void;
  handleMetricsUpdate: (serverId: string, metrics: ServerRuntimeMetrics) => void;
  handleServerUpdated: (updated: ServerWithMetrics) => void;
  handleServerDeleted: (serverId: string) => void;
  upsertServer: (server: ServerWithMetrics) => void;
}

const chatStreamListeners = new Set<(event: ChatRealtimeEvent) => void>();

const PanelContext = createContext<PanelContextValue | null>(null);

export function usePanel(): PanelContextValue {
  const ctx = useContext(PanelContext);
  if (!ctx) {
    throw new Error('usePanel harus digunakan di dalam PanelShell');
  }
  return ctx;
}

export default function PanelShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const themeMode = useThemeMode();
  const accentColor = useAccentColor();

  const [user, setUser] = useState<PublicUser | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [servers, setServers] = useState<ServerWithMetrics[]>([]);
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [lastHostSnapshotAt, setLastHostSnapshotAt] = useState(0);
  const [filesVersionByServer, setFilesVersionByServer] = useState<Record<string, number>>({});
  const [domainVersions, setDomainVersions] = useState<Record<string, number>>({});
  const [deletedServerIds, setDeletedServerIds] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const lastStreamAtRef = useRef<number>(0);

  const serverMatch = pathname.match(
    /^\/server\/([^/]+?)(?:\/(files|schedules|activity|settings))?\/?$/
  );
  const activeServerId = serverMatch ? decodeURIComponent(serverMatch[1]) : null;
  const matchedTab = serverMatch?.[2];
  const activeServerTab: ServerTab =
    matchedTab === 'files' ||
    matchedTab === 'schedules' ||
    matchedTab === 'activity' ||
    matchedTab === 'settings'
      ? matchedTab
      : 'console';
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isHostRoute = pathname === '/host' || pathname.startsWith('/host/');
  const isChatRoute = pathname === '/chat' || pathname.startsWith('/chat/');
  const activeAdminSection: 'users' | 'servers' | null = pathname.startsWith('/admin/server')
    ? 'servers'
    : isAdminRoute
    ? 'users'
    : null;

  const isChatRouteRef = useRef(isChatRoute);
  useEffect(() => {
    isChatRouteRef.current = isChatRoute;
  }, [isChatRoute]);

  const effectiveUnreadChatCount = isChatRoute ? 0 : unreadChatCount;

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [meRes, srvRes, hostRes] = await Promise.all([
        apiFetch<{ user: PublicUser | null }>('/api/auth/me'),
        apiFetch<{ servers: ServerWithMetrics[] }>('/api/servers'),
        apiFetch<{ host: HostInfo }>('/api/host'),
      ]);
      if (!meRes.user) {
        setAuthToken(null);
        setUser(null);
        setServers([]);
        const currentPath =
          typeof window !== 'undefined' ? window.location.pathname : '/';
        const nextQuery =
          currentPath && currentPath !== '/'
            ? `?next=${encodeURIComponent(currentPath)}`
            : '';
        router.replace(`/login${nextQuery}`);
        return;
      }
      const nextUser = meRes.user;
      setUser((prev) =>
        prev &&
        prev.id === nextUser.id &&
        prev.role === nextUser.role &&
        prev.name === nextUser.name &&
        prev.email === nextUser.email &&
        prev.tokenVersion === nextUser.tokenVersion &&
        Boolean(prev.suspended) === Boolean(nextUser.suspended)
          ? prev
          : nextUser
      );
      if (Array.isArray(srvRes.servers)) {
        setServers(srvRes.servers);
      }
      if (hostRes.host) {
        setHostInfo(hostRes.host);
        setLastHostSnapshotAt(Date.now());
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        if (err.status === 403) {
          void showErrorToast('Akses Ditolak', err.message || 'Akun Anda sedang disuspend.');
        }
        setAuthToken(null);
        setUser(null);
        setServers([]);
        const currentPath =
          typeof window !== 'undefined' ? window.location.pathname : '/';
        const nextQuery =
          currentPath && currentPath !== '/'
            ? `?next=${encodeURIComponent(currentPath)}`
            : '';
        router.replace(`/login${nextQuery}`);
      }
    } finally {
      setLoadingData(false);
    }
  }, [router]);

  useEffect(() => {
    let mounted = true;
    async function checkSession() {
      try {
        const res = await apiFetch<{ user: PublicUser | null }>('/api/auth/me');
        if (!mounted) return;
        if (res.user) {
          setUser(res.user);
        } else {
          const currentPath =
            typeof window !== 'undefined' ? window.location.pathname : '/';
          const nextQuery =
            currentPath && currentPath !== '/'
              ? `?next=${encodeURIComponent(currentPath)}`
              : '';
          router.replace(`/login${nextQuery}`);
        }
      } catch {
        if (mounted) {
          const currentPath =
            typeof window !== 'undefined' ? window.location.pathname : '/';
          const nextQuery =
            currentPath && currentPath !== '/'
              ? `?next=${encodeURIComponent(currentPath)}`
              : '';
          router.replace(`/login${nextQuery}`);
        }
      } finally {
        if (mounted) setCheckingAuth(false);
      }
    }
    void checkSession();
    return () => {
      mounted = false;
    };
  }, [router]);

  const userId = user?.id ?? null;

  const refreshHostInfo = useCallback(async () => {
    try {
      const res = await apiFetch<{ host: HostInfo }>('/api/host');
      if (res.host) {
        setHostInfo(res.host);
        setLastHostSnapshotAt(Date.now());
      }
    } catch {
    }
  }, []);

  useEffect(() => {
    if (lastHostSnapshotAt > 0) {
      lastStreamAtRef.current = lastHostSnapshotAt;
    }
  }, [lastHostSnapshotAt]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    lastStreamAtRef.current = Date.now();

    void Promise.resolve().then(() => {
      if (active) {
        void loadWorkspaceData();
      }
    });

    const handleUnauthorized = () => {
      setAuthToken(null);
      setUser(null);
      setServers([]);
      const currentPath =
        typeof window !== 'undefined' ? window.location.pathname : '/';
      const nextQuery =
        currentPath && currentPath !== '/'
          ? `?next=${encodeURIComponent(currentPath)}`
          : '';
      router.replace(`/login${nextQuery}`);
    };

    const disconnect = connectSseStream({
      url: '/api/stream',
      getHeaders: buildAuthHeaders,
      onActivity: () => {
        if (active) {
          lastStreamAtRef.current = Date.now();
        }
      },
      onEvent: (eventName, payload) => {
        if (!active) return;
        const now = Date.now();
        lastStreamAtRef.current = now;
        if (eventName === 'auth-error') {
          const msg =
            payload && typeof payload === 'object' && 'error' in payload
              ? String((payload as { error?: string }).error || '')
              : '';
          if (msg) {
            void showErrorToast('Sesi Dihentikan', msg);
          }
          handleUnauthorized();
          return;
        }
        if (eventName === 'files-changed' && payload && typeof payload === 'object') {
          const serverId = (payload as { serverId?: string }).serverId;
          if (serverId) {
            setFilesVersionByServer((prev) => ({
              ...prev,
              [serverId]: (prev[serverId] || 0) + 1,
            }));
          }
          return;
        }
        if (eventName === 'chat' && payload && typeof payload === 'object') {
          const chatEvt = payload as ChatRealtimeEvent;
          if (
            chatEvt.type === 'message' &&
            chatEvt.message?.userId !== userId &&
            !isChatRouteRef.current
          ) {
            setUnreadChatCount((c) => Math.min(99, c + 1));
          }
          for (const listener of chatStreamListeners) {
            listener(chatEvt);
          }
          return;
        }
        if (eventName === 'domain-changed' && payload && typeof payload === 'object') {
          const { serverId, domain } = payload as { serverId?: string; domain?: string };
          if (domain) {
            const key = serverId ? `server:${serverId}:${domain}` : `global:${domain}`;
            setDomainVersions((prev) => ({
              ...prev,
              [key]: (prev[key] || 0) + 1,
            }));
          }
          return;
        }
        if (eventName === 'snapshot' && payload && typeof payload === 'object') {
          const data = payload as {
            user?: PublicUser;
            servers?: ServerWithMetrics[];
            host?: HostInfo;
          };
          if (data.user) {
            const nextUser = data.user;
            setUser((prev) =>
              prev &&
              prev.id === nextUser.id &&
              prev.role === nextUser.role &&
              prev.name === nextUser.name &&
              prev.email === nextUser.email &&
              prev.tokenVersion === nextUser.tokenVersion &&
              Boolean(prev.suspended) === Boolean(nextUser.suspended)
                ? prev
                : nextUser
            );
          }
          if (Array.isArray(data.servers)) {
            setServers(data.servers);
          }
          if (data.host) {
            setHostInfo(data.host);
            setLastHostSnapshotAt(now);
          }
          setLoadingData(false);
        }
      },
      onHttpError: (status) => {
        if (!active) return;
        if (status === 401 || status === 403) {
          handleUnauthorized();
        }
        setLoadingData(false);
      },
    });

    const fallbackTimer = setInterval(() => {
      if (!active) return;
      if (Date.now() - lastStreamAtRef.current < 2500) return;
      void loadWorkspaceData();
    }, 2000);

    return () => {
      active = false;
      clearInterval(fallbackTimer);
      disconnect();
    };
  }, [userId, router, loadWorkspaceData]);

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
    }
    setAuthToken(null);
    setUser(null);
    setServers([]);
    void showInfoToast('Berhasil keluar');
    router.replace('/login');
  }, [router]);

  const handleMetricsUpdate = useCallback(
    (serverId: string, metrics: ServerRuntimeMetrics) => {
      setServers((prev) => {
        const idx = prev.findIndex((s) => s.id === serverId);
        if (idx === -1) return prev;
        const cur = prev[idx].metrics;
        if (
          cur.status === metrics.status &&
          cur.uptimeSeconds === metrics.uptimeSeconds &&
          cur.cpuPercent === metrics.cpuPercent &&
          cur.memoryMb === metrics.memoryMb &&
          cur.networkRxBytesPerSec === metrics.networkRxBytesPerSec &&
          cur.networkTxBytesPerSec === metrics.networkTxBytesPerSec &&
          Boolean(cur.awaitingInput) === Boolean(metrics.awaitingInput)
        ) {
          return prev;
        }
        const next = [...prev];
        next[idx] = { ...prev[idx], metrics };
        return next;
      });
    },
    []
  );

  const handleServerUpdated = useCallback(
    (updated: ServerWithMetrics) => {
      setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      void loadWorkspaceData();
    },
    [loadWorkspaceData]
  );

  const handleServerDeleted = useCallback(
    (serverId: string) => {
      setDeletedServerIds((prev) => (prev.includes(serverId) ? prev : [...prev, serverId]));
      setServers((prev) => prev.filter((s) => s.id !== serverId));
      void loadWorkspaceData();
      if (activeServerId === serverId) {
        router.replace('/');
      }
    },
    [activeServerId, loadWorkspaceData, router]
  );

  const upsertServer = useCallback((server: ServerWithMetrics) => {
    setServers((prev) => {
      const idx = prev.findIndex((s) => s.id === server.id);
      if (idx === -1) return [server, ...prev];
      const next = [...prev];
      next[idx] = server;
      return next;
    });
  }, []);

  const clearUnreadChat = useCallback(() => {
    setUnreadChatCount(0);
  }, []);

  const subscribeChatStream = useCallback(
    (listener: (event: ChatRealtimeEvent) => void) => {
      chatStreamListeners.add(listener);
      return () => {
        chatStreamListeners.delete(listener);
      };
    },
    []
  );

  const openCreateModal = useCallback(() => {
    setCreateOpen(true);
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  const openCommandPalette = useCallback(() => {
    setCommandOpen(true);
  }, []);

  const openProfileModal = useCallback(() => {
    setProfileOpen(true);
  }, []);

  const activeServer = useMemo(
    () => (activeServerId ? servers.find((s) => s.id === activeServerId) || null : null),
    [servers, activeServerId]
  );

  const runningCount = useMemo(
    () => servers.filter((s) => s.metrics.status === 'running').length,
    [servers]
  );

  const contextValue = useMemo<PanelContextValue | null>(
    () =>
      user
        ? {
            user,
            servers,
            hostInfo,
            loadingData,
            lastHostSnapshotAt,
            filesVersionByServer,
            domainVersions,
            deletedServerIds,
            unreadChatCount: effectiveUnreadChatCount,
            clearUnreadChat,
            subscribeChatStream,
            loadWorkspaceData,
            refreshHostInfo,
            openCreateModal,
            openCommandPalette,
            openProfileModal,
            handleMetricsUpdate,
            handleServerUpdated,
            handleServerDeleted,
            upsertServer,
          }
        : null,
    [
      user,
      servers,
      hostInfo,
      loadingData,
      lastHostSnapshotAt,
      filesVersionByServer,
      domainVersions,
      deletedServerIds,
      effectiveUnreadChatCount,
      clearUnreadChat,
      subscribeChatStream,
      loadWorkspaceData,
      refreshHostInfo,
      openCreateModal,
      openCommandPalette,
      openProfileModal,
      handleMetricsUpdate,
      handleServerUpdated,
      handleServerDeleted,
      upsertServer,
    ]
  );

  if (checkingAuth || !user || !contextValue) {
    return (
      <WorkspaceBootSkeleton
        routeKind={
          activeServerId
            ? 'server'
            : isChatRoute
            ? 'chat'
            : isAdminRoute
            ? 'admin'
            : isHostRoute
            ? 'host'
            : 'dashboard'
        }
        serverTab={activeServerTab}
        adminSection={activeAdminSection ?? 'users'}
      />
    );
  }

  const encodedServerId = activeServerId ? encodeURIComponent(activeServerId) : '';
  const allServerTabs: {
    id: ServerTab;
    href: string;
    label: string;
    permission: ServerPermission;
    icon: React.ComponentType<{ className?: string }>;
  }[] = activeServerId
    ? [
        {
          id: 'console',
          href: `/server/${encodedServerId}`,
          label: 'Console',
          permission: 'console.read',
          icon: ZhIconTerminal,
        },
        {
          id: 'files',
          href: `/server/${encodedServerId}/files`,
          label: 'File Manager',
          permission: 'files.read',
          icon: ZhIconFile,
        },
        {
          id: 'schedules',
          href: `/server/${encodedServerId}/schedules`,
          label: 'Jadwal',
          permission: 'schedules.manage',
          icon: ZhIconClock,
        },
        {
          id: 'activity',
          href: `/server/${encodedServerId}/activity`,
          label: 'Aktivitas',
          permission: 'activity.read',
          icon: ZhIconActivity,
        },
        {
          id: 'settings',
          href: `/server/${encodedServerId}/settings`,
          label: 'Pengaturan',
          permission: 'settings.manage',
          icon: ZhIconGear,
        },
      ]
    : [];

  const serverTabs = activeServer
    ? allServerTabs.filter((tab) => hasServerPermission(activeServer.permissions, tab.permission))
    : allServerTabs;

  const activeTabLabel =
    allServerTabs.find((t) => t.id === activeServerTab)?.label || 'Console';

  const navLinkClass = (active: boolean) =>
    `w-full min-h-[40px] px-3 rounded-[14px] text-[13px] font-bold flex items-center justify-between gap-2 transition-all whitespace-nowrap border-[2.5px] ${
      active
        ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] border-[var(--ink)] shadow-[var(--sh-s)]'
        : 'border-transparent text-[var(--dim)] hover:bg-[var(--card)] hover:text-[var(--text)] hover:border-[var(--ink)]'
    }`;

  const dockItems = [
    {
      id: 'home',
      label: 'Server',
      href: '/',
      active: !activeServerId && !isChatRoute && !isHostRoute && !isAdminRoute,
      icon: ZhIconServer,
      badge: servers.length > 0 ? runningCount : 0,
    },
    {
      id: 'chat',
      label: 'Chat',
      href: '/chat',
      active: isChatRoute,
      icon: ZhIconChat,
      badge: effectiveUnreadChatCount > 0 ? effectiveUnreadChatCount : 0,
    },
    {
      id: 'host',
      label: 'Host',
      href: '/host',
      active: isHostRoute,
      icon: ZhIconChart,
    },
    ...(user.role === 'admin'
      ? [
          {
            id: 'admin',
            label: 'Admin',
            href: '/admin/user',
            active: isAdminRoute,
            icon: ZhIconCrown,
          },
        ]
      : [
          {
            id: 'create',
            label: 'Buat',
            href: '#create',
            active: false,
            icon: ZhIconPlus,
          },
        ]),
  ];

  const activeDockIndex = Math.max(
    0,
    dockItems.findIndex((item) => item.active)
  );

  const sidebarContent = (
    <>
      <div className="h-16 px-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card)] flex items-center justify-between shrink-0">
        <Link
          href="/"
          onClick={() => setMobileNavOpen(false)}
          className="flex items-center gap-2.5 whitespace-nowrap shrink-0 group"
        >
          <span className="zh-qi !w-9 !h-9 !rounded-[12px] bg-[rgb(var(--acc))] text-[var(--ink)] group-hover:-translate-y-0.5 transition-transform">
            <ZhIconBrandLogo className="w-5 h-5" />
          </span>
          <div className="leading-none">
            <div className="text-[18px] font-bold tracking-[-0.03em] text-[var(--text)]">
              WanSpace
            </div>
            <div className="text-[10px] font-mono font-semibold text-[var(--dim)] mt-0.5">
              panel.wanspace.biz.id
            </div>
          </div>
        </Link>

        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Tutup menu"
          className="lg:hidden zh-ib !w-9 !h-9"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3 pb-1 shrink-0">
        <button
          type="button"
          onClick={() => {
            setMobileNavOpen(false);
            setCommandOpen(true);
          }}
          className="zh-search w-full cursor-pointer hover:border-[rgb(var(--acc))]"
        >
          <ZhIconSearch className="w-4 h-4 text-[var(--dim)] shrink-0" />
          <span className="flex-1 text-left text-[13px] font-semibold text-[var(--mute)] truncate">
            Cari cepat...
          </span>
          <kbd className="hidden sm:inline-flex items-center gap-0.5 text-[10.5px] font-mono font-bold px-1.5 py-0.5 rounded-[7px] bg-[var(--card2)] border border-[var(--ink)] text-[var(--dim)] shrink-0">
            <CommandIcon className="w-2.5 h-2.5" />K
          </kbd>
        </button>
      </div>

      <nav className="flex-1 px-3 py-2 space-y-5 overflow-y-auto" aria-label="Navigasi utama">
        <div className="space-y-1.5">
          <div className="zh-sect px-2 pb-0.5">Navigasi</div>

          <Link
            href="/"
            onClick={() => setMobileNavOpen(false)}
            className={navLinkClass(
              !activeServerId && !isChatRoute && !isAdminRoute && !isHostRoute
            )}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <ZhIconServer className="w-4 h-4 shrink-0" />
              <span className="truncate">Daftar Server</span>
            </span>
            <span className="zh-tag card2 tabular-nums shrink-0">{servers.length}</span>
          </Link>

          <Link
            href="/chat"
            onClick={() => setMobileNavOpen(false)}
            className={navLinkClass(!activeServerId && isChatRoute)}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <ZhIconChat className="w-4 h-4 shrink-0" />
              <span className="truncate">Global Chat</span>
            </span>
            {effectiveUnreadChatCount > 0 ? (
              <span className="zh-tag tabular-nums shrink-0">{effectiveUnreadChatCount}</span>
            ) : (
              <span className="zh-tag acc shrink-0">Live</span>
            )}
          </Link>

          <Link
            href="/host"
            onClick={() => setMobileNavOpen(false)}
            className={navLinkClass(!activeServerId && isHostRoute)}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <ZhIconChart className="w-4 h-4 shrink-0" />
              <span className="truncate">Resource Host</span>
            </span>
            {hostInfo && (
              <span className="zh-tag sky tabular-nums shrink-0">
                {Math.round(hostInfo.hostCpuPercent)}%
              </span>
            )}
          </Link>

          {user.role === 'admin' && (
            <div className="pt-2 space-y-1.5">
              <div className="zh-sect px-2 pb-0.5">Admin Panel</div>
              <Link
                href="/admin/user"
                onClick={() => setMobileNavOpen(false)}
                className={navLinkClass(!activeServerId && activeAdminSection === 'users')}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <ZhIconUsers className="w-4 h-4 shrink-0" />
                  <span className="truncate">Kelola User</span>
                </span>
              </Link>
              <Link
                href="/admin/server"
                onClick={() => setMobileNavOpen(false)}
                className={navLinkClass(!activeServerId && activeAdminSection === 'servers')}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <ZhIconActivity className="w-4 h-4 shrink-0" />
                  <span className="truncate">Kelola Server</span>
                </span>
              </Link>
            </div>
          )}
        </div>

        {activeServerId && (
          <div className="space-y-1.5 pt-3 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.16)]">
            <div className="zh-sect px-2 pb-0.5 truncate">
              {activeServer ? activeServer.name : activeServerId}
            </div>
            {serverTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeServerTab === tab.id;
              return (
                <Link
                  key={tab.id}
                  href={tab.href}
                  onClick={() => setMobileNavOpen(false)}
                  className={navLinkClass(isActive)}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        )}

        {servers.length > 0 && (
          <div className="space-y-1.5 pt-3 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.16)]">
            <div className="zh-sect px-2 pb-0.5 justify-between">
              <span>Akses Cepat</span>
              <span className="font-mono tabular-nums text-[var(--text)]">{runningCount} aktif</span>
            </div>
            <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
              {servers.slice(0, 8).map((srv) => {
                const isSelected = activeServerId === srv.id;
                const isRunning = srv.metrics.status === 'running';
                const isErr = srv.metrics.status === 'error';
                return (
                  <Link
                    key={srv.id}
                    href={`/server/${encodeURIComponent(srv.id)}`}
                    onClick={() => setMobileNavOpen(false)}
                    className={`w-full min-h-[34px] px-2.5 rounded-[12px] text-[12.5px] font-bold flex items-center justify-between gap-2 border-[2px] transition-all ${
                      isSelected
                        ? 'bg-[var(--card)] border-[var(--ink)] text-[var(--text)] shadow-[var(--sh-s)]'
                        : 'border-transparent text-[var(--dim)] hover:bg-[var(--card)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span className="truncate">{srv.name}</span>
                    <span
                      className={`text-[11px] font-mono font-bold tabular-nums shrink-0 ${
                        isRunning
                          ? 'text-[var(--ok)]'
                          : isErr
                          ? 'text-[var(--red)]'
                          : 'text-[var(--mute)]'
                      }`}
                    >
                      :{srv.port}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      <div className="p-3 border-t-[2.5px] border-[var(--ink)] bg-[var(--card)] space-y-2.5 shrink-0">
        {/* Accent Color Presets */}
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-bold text-[var(--dim)] uppercase tracking-wider">
            Aksen
          </span>
          <div className="flex items-center gap-1.5" role="group" aria-label="Warna aksen">
            {ACCENT_PRESETS.map((preset) => {
              const on = accentColor === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.label}
                  aria-label={`Warna aksen ${preset.label}`}
                  onClick={() => saveAccentColor(preset.id)}
                  style={{ backgroundColor: preset.swatch }}
                  className={`w-5 h-5 rounded-full border-[2px] border-[var(--ink)] transition-transform cursor-pointer ${
                    on ? 'scale-120 ring-2 ring-[var(--text)] ring-offset-1 ring-offset-[var(--card)]' : 'hover:scale-110'
                  }`}
                />
              );
            })}
          </div>
        </div>

        {/* Theme Mode Switcher */}
        <div
          role="radiogroup"
          aria-label="Pilih tema tampilan"
          className="zh-seg w-full grid grid-cols-3"
        >
          {(
            [
              { id: 'light', label: 'Terang', icon: ZhIconSun },
              { id: 'dark', label: 'Gelap', icon: ZhIconMoon },
              { id: 'system', label: 'Sistem', icon: Monitor },
            ] as const
          ).map((opt) => {
            const Icon = opt.icon;
            const active = themeMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`Tema ${opt.label}`}
                title={opt.label}
                onClick={() => saveThemeMode(opt.id)}
                className={active ? 'on !min-h-[30px]' : '!min-h-[30px]'}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>

        {/* User Profile Row */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              setProfileOpen(true);
            }}
            title="Pengaturan akun, tema & keamanan"
            className="min-w-0 flex-1 flex items-center gap-2.5 text-left rounded-[13px] px-2 py-1.5 bg-[var(--card2)] border-[2px] border-[var(--ink)] hover:-translate-y-0.5 transition-transform cursor-pointer"
          >
            <span className="w-8 h-8 rounded-full bg-[rgb(var(--acc))] text-[var(--me-t)] border-[2px] border-[var(--ink)] grid place-items-center font-bold text-xs shrink-0">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-bold truncate flex items-center gap-1 text-[var(--text)]">
                <span className="truncate">{user.name}</span>
                {user.role === 'admin' && <ZhIconOwnerBadge className="w-3.5 h-3.5 shrink-0" />}
              </div>
              <div className="text-[11px] text-[var(--dim)] truncate font-mono">
                {user.email}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={handleLogout}
            aria-label="Keluar dari akun"
            title="Keluar"
            className="zh-ib !w-10 !h-10 text-[var(--red)] hover:bg-[var(--red)] hover:text-white"
          >
            <ZhIconLogout className="w-4 h-4" />
          </button>
        </div>

        <div className="pt-1.5 border-t border-dashed border-[rgb(var(--wpc)/0.16)] flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[var(--dim)]">
          <span className="font-mono truncate">WanSpace Panel</span>
          <span className="shrink-0">
            Powered by <span className="font-mono font-bold text-[var(--text)]">cmnty</span>
          </span>
        </div>
      </div>
    </>
  );

  return (
    <PanelContext.Provider value={contextValue}>
      <div className="min-h-dvh text-[var(--text)] flex overflow-x-clip">
        <AnimatePresence>
          {mobileNavOpen && (
            <motion.div
              key="mobile-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-40 bg-black/50 lg:hidden"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
          )}
        </AnimatePresence>

        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:sticky lg:top-0 lg:h-dvh w-[264px] shrink-0 bg-[var(--bg2)] border-r-[2.5px] border-[var(--ink)] flex-col">
          {sidebarContent}
        </aside>

        {/* Mobile Drawer Sidebar */}
        <AnimatePresence>
          {mobileNavOpen && (
            <motion.aside
              key="mobile-drawer"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-y-0 left-0 z-50 w-[278px] bg-[var(--bg2)] border-r-[2.5px] border-[var(--ink)] flex flex-col lg:hidden shadow-[8px_0_0_var(--ink)]"
            >
              {sidebarContent}
            </motion.aside>
          )}
        </AnimatePresence>

        <div className="flex-1 min-w-0 flex flex-col">
          <header className="h-16 border-b-[2.5px] border-[var(--ink)] px-3 sm:px-6 flex items-center justify-between gap-3 bg-[var(--card)] shadow-[var(--sh-s)] sticky top-0 z-30">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Buka menu"
                className="lg:hidden zh-ib !w-10 !h-10"
              >
                <Menu className="w-4 h-4" />
              </button>

              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
                <Link
                  href="/"
                  className={`font-semibold text-[var(--dim)] hover:text-[var(--text)] transition-colors whitespace-nowrap shrink-0 ${
                    activeServerId || (isAdminRoute && user.role === 'admin') ? 'hidden sm:inline' : ''
                  }`}
                >
                  Panel
                </Link>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-[var(--mute)] shrink-0 ${
                    activeServerId || (isAdminRoute && user.role === 'admin') ? 'hidden sm:inline' : ''
                  }`}
                />
                {activeServerId ? (
                  <>
                    <Link
                      href={`/server/${encodedServerId}`}
                      className="font-bold text-[var(--text)] hover:underline truncate max-w-[140px] sm:max-w-xs"
                    >
                      {activeServer ? activeServer.name : activeServerId}
                    </Link>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--mute)] shrink-0" />
                    <span className="zh-tag acc shrink-0">{activeTabLabel}</span>
                  </>
                ) : isAdminRoute && user.role === 'admin' ? (
                  <>
                    <Link
                      href="/admin/user"
                      className="font-semibold text-[var(--dim)] hover:text-[var(--text)] transition-colors whitespace-nowrap shrink-0"
                    >
                      Admin
                    </Link>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--mute)] shrink-0" />
                    <span className="font-bold text-[var(--text)] whitespace-nowrap truncate">
                      {activeAdminSection === 'servers' ? 'Kelola Server' : 'Kelola User'}
                    </span>
                  </>
                ) : isChatRoute ? (
                  <span className="font-bold text-[var(--text)] whitespace-nowrap truncate">
                    Global Chat
                  </span>
                ) : isHostRoute ? (
                  <span className="font-bold text-[var(--text)] whitespace-nowrap truncate">
                    Resource Host
                  </span>
                ) : (
                  <span className="font-bold text-[var(--text)] whitespace-nowrap truncate">
                    Beranda Server
                  </span>
                )}
              </nav>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => saveThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
                aria-label="Ganti mode terang atau gelap"
                title="Ganti Tema"
                className="lg:hidden zh-ib !w-10 !h-10"
              >
                {themeMode === 'dark' ? (
                  <ZhIconSun className="w-4 h-4" />
                ) : (
                  <ZhIconMoon className="w-4 h-4" />
                )}
              </button>

              {activeServerId ? (
                <Link href="/" className="zh-btn sec sm">
                  <ZhIconServer className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Semua Server</span>
                  <span className="sm:hidden">Beranda</span>
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="zh-btn sm"
                >
                  <ZhIconPlus className="w-4 h-4 shrink-0" />
                  <span>Buat Server</span>
                </button>
              )}
            </div>
          </header>

          <main
            className={`flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full mx-auto ${
              isChatRoute ? 'pb-24 lg:pb-6' : 'pb-28 lg:pb-10'
            }`}
          >
            <motion.div
              key={
                activeServerId
                  ? `server:${activeServerId}`
                  : isAdminRoute
                  ? 'admin'
                  : pathname
              }
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
              className="min-w-0 w-full"
            >
              {children}
            </motion.div>
          </main>
        </div>

        {/* Zhaher Mobile Floating Dock */}
        {!activeServerId && (
          <nav className="zh-dock lg:hidden" aria-label="Menu utama">
            <span
              className="zh-dock-pill"
              style={{
                width: `calc((100% - 12px) / ${dockItems.length})`,
                transform: `translateX(${activeDockIndex * 100}%)`,
              }}
            />
            {dockItems.map((item) => {
              const Icon = item.icon;
              if (item.id === 'create') {
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={openCreateModal}
                    className="relative z-10 flex-1 min-w-0 h-[54px] rounded-[20px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-bold text-[var(--dim)] cursor-pointer"
                  >
                    <Icon className="w-5 h-5" />
                    <span>{item.label}</span>
                  </button>
                );
              }
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  className={`relative z-10 flex-1 min-w-0 h-[54px] rounded-[20px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-bold transition-colors ${
                    item.active ? 'text-[var(--me-t)]' : 'text-[var(--dim)]'
                  }`}
                >
                  <Icon className={`w-5 h-5 transition-transform ${item.active ? 'scale-110' : ''}`} />
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="absolute top-1 left-[calc(50%+6px)] min-w-[17px] h-[17px] px-1 rounded-full bg-[var(--yellow)] text-[#241a00] border-[1.5px] border-[var(--ink)] text-[9.5px] font-bold grid place-items-center tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        )}

        <CreateServerModal
          open={createOpen}
          hostInfo={hostInfo}
          isAdmin={user.role === 'admin'}
          currentUserId={user.id}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            upsertServer(created);
            void loadWorkspaceData();
            router.push(`/server/${encodeURIComponent(created.id)}`);
          }}
        />

        <CommandPalette
          open={commandOpen}
          onOpenChange={setCommandOpen}
          user={user}
          servers={servers}
          onOpenCreateServer={openCreateModal}
          onOpenProfile={() => setProfileOpen(true)}
          onLogout={handleLogout}
        />

        <ProfileModal
          open={profileOpen}
          user={user}
          logsVersion={domainVersions['global:logs'] || 0}
          onClose={() => setProfileOpen(false)}
          onUpdated={(updatedUser) => {
            setUser(updatedUser);
          }}
        />
      </div>
    </PanelContext.Provider>
  );
}
