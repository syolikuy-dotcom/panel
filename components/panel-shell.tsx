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
import {
  Activity,
  Archive,
  ArrowLeft,
  CalendarClock,
  ChevronRight,
  Command as CommandIcon,
  Cpu,
  Database,
  FolderOpen,
  KeyRound,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plus,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { ApiError, apiFetch, buildAuthHeaders, setAuthToken } from '@/lib/api';
import { hasServerPermission } from '@/lib/permissions';
import CreateServerModal from './create-server-modal';
import CommandPalette from './command-palette';
import ProfileModal from './profile-modal';
import { WorkspaceBootSkeleton } from './skeletons';
import { connectSseStream } from '@/lib/sse';
import { saveThemeMode, useThemeMode } from '@/lib/theme';
import { showErrorToast, showInfoToast } from '@/lib/alerts';
import type {
  HostInfo,
  PublicUser,
  ServerPermission,
  ServerRuntimeMetrics,
  ServerWithMetrics,
} from '@/lib/types';

export type ServerTab =
  | 'console'
  | 'files'
  | 'databases'
  | 'backups'
  | 'schedules'
  | 'users'
  | 'activity'
  | 'settings';

interface PanelContextValue {
  user: PublicUser;
  servers: ServerWithMetrics[];
  hostInfo: HostInfo | null;
  loadingData: boolean;
  lastHostSnapshotAt: number;
  filesVersionByServer: Record<string, number>;
  domainVersions: Record<string, number>;
  deletedServerIds: string[];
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
  const lastStreamAtRef = useRef<number>(0);

  const serverMatch = pathname.match(
    /^\/server\/([^/]+?)(?:\/(files|databases|backups|schedules|users|activity|settings))?\/?$/
  );
  const activeServerId = serverMatch ? decodeURIComponent(serverMatch[1]) : null;
  const matchedTab = serverMatch?.[2];
  const activeServerTab: ServerTab =
    matchedTab === 'files' ||
    matchedTab === 'databases' ||
    matchedTab === 'backups' ||
    matchedTab === 'schedules' ||
    matchedTab === 'users' ||
    matchedTab === 'activity' ||
    matchedTab === 'settings'
      ? matchedTab
      : 'console';
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isHostRoute = pathname === '/host' || pathname.startsWith('/host/');
  const isSecurityRoute = pathname === '/security' || pathname.startsWith('/security/');
  const activeAdminSection: 'users' | 'servers' | 'api' | null =
    pathname.startsWith('/admin/api')
      ? 'api'
      : pathname.startsWith('/admin/server')
      ? 'servers'
      : isAdminRoute
      ? 'users'
      : null;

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
            : isAdminRoute
            ? 'admin'
            : isHostRoute
            ? 'host'
            : isSecurityRoute
            ? 'security'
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
          icon: Terminal,
        },
        {
          id: 'files',
          href: `/server/${encodedServerId}/files`,
          label: 'File Manager',
          permission: 'files.read',
          icon: FolderOpen,
        },
        {
          id: 'databases',
          href: `/server/${encodedServerId}/databases`,
          label: 'Database',
          permission: 'databases.manage',
          icon: Database,
        },
        {
          id: 'backups',
          href: `/server/${encodedServerId}/backups`,
          label: 'Backup',
          permission: 'backups.manage',
          icon: Archive,
        },
        {
          id: 'schedules',
          href: `/server/${encodedServerId}/schedules`,
          label: 'Jadwal',
          permission: 'schedules.manage',
          icon: CalendarClock,
        },
        {
          id: 'users',
          href: `/server/${encodedServerId}/users`,
          label: 'Kolaborator',
          permission: 'users.manage',
          icon: Users,
        },
        {
          id: 'activity',
          href: `/server/${encodedServerId}/activity`,
          label: 'Aktivitas',
          permission: 'activity.read',
          icon: Activity,
        },
        {
          id: 'settings',
          href: `/server/${encodedServerId}/settings`,
          label: 'Pengaturan',
          permission: 'settings.manage',
          icon: Settings,
        },
      ]
    : [];

  const serverTabs = activeServer
    ? allServerTabs.filter((tab) => hasServerPermission(activeServer.permissions, tab.permission))
    : allServerTabs;

  const activeTabLabel =
    allServerTabs.find((t) => t.id === activeServerTab)?.label || 'Console';

  const sidebarContent = (
    <>
      <div className="h-14 px-4 border-b border-zinc-200 dark:border-zinc-800/90 flex items-center justify-between shrink-0">
        <Link
          href="/"
          onClick={() => setMobileNavOpen(false)}
          className="text-sm font-bold tracking-tight text-zinc-950 dark:text-zinc-50 whitespace-nowrap shrink-0"
        >
          cmnty
        </Link>

        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Tutup menu"
          className="lg:hidden w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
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
          className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 text-xs text-zinc-500 dark:text-zinc-400 flex items-center justify-between gap-2 transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Cari cepat...</span>
          </span>
          <kbd className="hidden sm:inline-flex items-center gap-0.5 text-[10px] font-mono text-zinc-400 shrink-0">
            <CommandIcon className="w-2.5 h-2.5" />K
          </kbd>
        </button>
      </div>

      <nav className="flex-1 px-3 py-2 space-y-5 overflow-y-auto" aria-label="Navigasi utama">
        <div className="space-y-1">
          <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
            Navigasi
          </div>

          <Link
            href="/"
            onClick={() => setMobileNavOpen(false)}
            className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center justify-between gap-2 transition-colors whitespace-nowrap ${
              !activeServerId && !isAdminRoute && !isHostRoute && !isSecurityRoute
                ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Server className="w-4 h-4 shrink-0" />
              <span className="truncate">Daftar Server</span>
            </span>
            <span className="text-[11px] font-mono tabular-nums opacity-75 shrink-0">
              {servers.length}
            </span>
          </Link>

          <Link
            href="/host"
            onClick={() => setMobileNavOpen(false)}
            className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center justify-between gap-2 transition-colors whitespace-nowrap ${
              !activeServerId && isHostRoute
                ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Cpu className="w-4 h-4 shrink-0" />
              <span className="truncate">Resource Host</span>
            </span>
            {hostInfo && (
              <span className="text-[11px] font-mono tabular-nums opacity-75 shrink-0">
                {Math.round(hostInfo.hostCpuPercent)}%
              </span>
            )}
          </Link>

          <Link
            href="/security"
            onClick={() => setMobileNavOpen(false)}
            className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
              !activeServerId && isSecurityRoute
                ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span className="truncate">Keamanan &amp; API</span>
          </Link>

          {user.role === 'admin' && (
            <>
              <Link
                href="/admin/user"
                onClick={() => setMobileNavOpen(false)}
                className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                  !activeServerId && activeAdminSection === 'users'
                    ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <span className="truncate">Kelola User</span>
              </Link>
              <Link
                href="/admin/server"
                onClick={() => setMobileNavOpen(false)}
                className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                  !activeServerId && activeAdminSection === 'servers'
                    ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Activity className="w-4 h-4 shrink-0" />
                <span className="truncate">Kelola Server</span>
              </Link>
              <Link
                href="/admin/api"
                onClick={() => setMobileNavOpen(false)}
                className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                  !activeServerId && activeAdminSection === 'api'
                    ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                <span className="truncate">Application API</span>
              </Link>
            </>
          )}
        </div>

        {activeServerId && (
          <div className="space-y-1 pt-3 border-t border-zinc-200 dark:border-zinc-800/90">
            <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 truncate">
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
                  className={`w-full h-9 px-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-zinc-900 dark:bg-zinc-800 text-white dark:text-zinc-100'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </Link>
              );
            })}
          </div>
        )}

        {servers.length > 0 && (
          <div className="space-y-1 pt-3 border-t border-zinc-200 dark:border-zinc-800/90">
            <div className="px-2.5 pb-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
              <span>Akses Cepat</span>
              <span className="font-mono tabular-nums">{runningCount} aktif</span>
            </div>
            <div className="space-y-0.5 max-h-48 overflow-y-auto pr-0.5">
              {servers.slice(0, 8).map((srv) => {
                const isSelected = activeServerId === srv.id;
                const isRunning = srv.metrics.status === 'running';
                const isErr = srv.metrics.status === 'error';
                return (
                  <Link
                    key={srv.id}
                    href={`/server/${encodeURIComponent(srv.id)}`}
                    onClick={() => setMobileNavOpen(false)}
                    className={`w-full h-8 px-2.5 rounded-md text-xs flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? 'bg-zinc-200/80 dark:bg-zinc-800/80 text-zinc-950 dark:text-zinc-50 font-medium'
                        : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-zinc-900/70 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <span className="truncate">{srv.name}</span>
                    <span
                      className={`text-[10px] font-mono tabular-nums shrink-0 ${
                        isRunning
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : isErr
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-zinc-400 dark:text-zinc-500'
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

      <div className="p-3 border-t border-zinc-200 dark:border-zinc-800/90 space-y-2.5 shrink-0">
        <div
          role="radiogroup"
          aria-label="Pilih tema tampilan"
          className="grid grid-cols-3 gap-1 p-1 rounded-md bg-zinc-200/60 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
        >
          {(
            [
              { id: 'light', label: 'Light', icon: Sun },
              { id: 'dark', label: 'Dark', icon: Moon },
              { id: 'system', label: 'System', icon: Monitor },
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
                className={`h-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              setProfileOpen(true);
            }}
            title="Pengaturan akun & password"
            className="min-w-0 flex-1 text-left rounded-md px-1.5 py-1 -mx-1.5 hover:bg-zinc-200/60 dark:hover:bg-zinc-900 transition-colors cursor-pointer group"
          >
            <div className="text-xs font-semibold truncate flex items-center gap-1.5 text-zinc-900 dark:text-zinc-100">
              <span className="truncate">{user.name}</span>
              <UserCog className="w-3 h-3 text-zinc-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
            </div>
            <div className="text-[11px] text-zinc-500 truncate font-mono">
              {user.role === 'admin' ? `admin · ${user.email}` : user.email}
            </div>
          </button>

          <button
            type="button"
            onClick={handleLogout}
            aria-label="Keluar dari akun"
            title="Keluar"
            className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </>
  );

  return (
    <PanelContext.Provider value={contextValue}>
      <div className="min-h-screen bg-white dark:bg-[#09090B] text-zinc-900 dark:text-zinc-100 flex overflow-x-clip">
        <AnimatePresence>
          {mobileNavOpen && (
            <motion.div
              key="mobile-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] lg:hidden"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
          )}
        </AnimatePresence>

        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:sticky lg:top-0 lg:h-screen w-60 shrink-0 bg-zinc-50 dark:bg-[#0C0C0E] border-r border-zinc-200 dark:border-zinc-800/90 flex-col">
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
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="fixed inset-y-0 left-0 z-50 w-64 bg-zinc-50 dark:bg-[#0C0C0E] border-r border-zinc-200 dark:border-zinc-800/90 flex flex-col lg:hidden shadow-2xl"
            >
              {sidebarContent}
            </motion.aside>
          )}
        </AnimatePresence>

        <div className="flex-1 min-w-0 flex flex-col">
          <header className="h-14 border-b border-zinc-200 dark:border-zinc-800/90 px-3 sm:px-6 flex items-center justify-between gap-4 bg-white/80 dark:bg-[#09090B]/85 backdrop-blur-sm sticky top-0 z-30">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Buka menu"
                className="lg:hidden w-8 h-8 rounded-md bg-zinc-100 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-800 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>

              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs min-w-0">
                <Link
                  href="/"
                  className={`text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 ${
                    activeServerId || (isAdminRoute && user.role === 'admin') ? 'hidden sm:inline' : ''
                  }`}
                >
                  Panel
                </Link>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-zinc-400 shrink-0 ${
                    activeServerId || (isAdminRoute && user.role === 'admin') ? 'hidden sm:inline' : ''
                  }`}
                />
                {activeServerId ? (
                  <>
                    <Link
                      href={`/server/${encodedServerId}`}
                      className="font-semibold text-zinc-900 dark:text-zinc-100 hover:underline truncate max-w-[140px] sm:max-w-xs"
                    >
                      {activeServer ? activeServer.name : activeServerId}
                    </Link>
                    <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="text-zinc-600 dark:text-zinc-400 whitespace-nowrap shrink-0">
                      {activeTabLabel}
                    </span>
                  </>
                ) : isAdminRoute && user.role === 'admin' ? (
                  <>
                    <Link
                      href="/admin/user"
                      className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
                    >
                      Manajemen
                    </Link>
                    <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap truncate">
                      {activeAdminSection === 'api'
                        ? 'Application API'
                        : activeAdminSection === 'servers'
                        ? 'Server'
                        : 'User'}
                    </span>
                  </>
                ) : isHostRoute ? (
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap truncate">
                    Resource Host
                  </span>
                ) : isSecurityRoute ? (
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap truncate">
                    Keamanan &amp; API
                  </span>
                ) : (
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap truncate">
                    Daftar Server
                  </span>
                )}
              </nav>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeServerId ? (
                <Link
                  href="/"
                  className="h-8 px-3 rounded-md bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                  <span>Semua Server</span>
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="h-8 px-3.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 text-xs font-medium inline-flex items-center gap-1.5 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>Buat Server</span>
                </button>
              )}
            </div>
          </header>

          <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full mx-auto">
            <motion.div
              key={pathname}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {children}
            </motion.div>
          </main>
        </div>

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
          onClose={() => setProfileOpen(false)}
          onUpdated={(updatedUser) => {
            setUser(updatedUser);
          }}
        />
      </div>
    </PanelContext.Provider>
  );
}
