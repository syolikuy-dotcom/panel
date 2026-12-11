'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import {
  Activity,
  Archive,
  ArrowLeft,
  CalendarClock,
  Check,
  Copy,
  Database,
  FolderOpen,
  Lock,
  Settings,
  ShieldAlert,
  Terminal,
  Users,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { hasServerPermission } from '@/lib/permissions';
import { showErrorToast, showSuccessToast } from '@/lib/alerts';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel, type ServerTab } from './panel-shell';
import ServerConsoleTab from './server-console';
import ServerFilesTab from './server-files';
import ServerDatabasesTab from './server-databases';
import ServerBackupsTab from './server-backups';
import ServerSchedulesTab from './server-schedules';
import ServerUsersTab from './server-users';
import ServerActivityTab from './server-activity';
import ServerSettingsTab from './server-settings';
import { ServerWorkspaceSkeleton } from './skeletons';
import type {
  ServerPermission,
  ServerRuntimeMetrics,
  ServerWithMetrics,
} from '@/lib/types';

interface ServerWorkspaceViewProps {
  serverId: string;
  activeTab: ServerTab;
}

const TAB_PERMISSION_MAP: Record<ServerTab, ServerPermission> = {
  console: 'console.read',
  files: 'files.read',
  databases: 'databases.manage',
  backups: 'backups.manage',
  schedules: 'schedules.manage',
  users: 'users.manage',
  activity: 'activity.read',
  settings: 'settings.manage',
};

export default function ServerWorkspaceView({
  serverId,
  activeTab,
}: ServerWorkspaceViewProps) {
  const {
    user,
    servers,
    loadingData,
    deletedServerIds,
    handleMetricsUpdate,
    handleServerUpdated,
    handleServerDeleted,
    upsertServer,
  } = usePanel();

  const isDeleted = deletedServerIds.includes(serverId);
  const liveServer = isDeleted ? null : servers.find((s) => s.id === serverId) || null;
  const [cachedEntry, setCachedEntry] = useState<{ id: string; server: ServerWithMetrics } | null>(
    () => (liveServer ? { id: serverId, server: liveServer } : null)
  );
  const [checkedServerId, setCheckedServerId] = useState<string | null>(null);
  const [notFoundServerId, setNotFoundServerId] = useState<string | null>(null);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  const [unsuspending, setUnsuspending] = useState(false);

  const notFound = !liveServer && notFoundServerId === serverId;
  const server = isDeleted
    ? null
    : liveServer || (cachedEntry?.id === serverId && !notFound ? cachedEntry.server : null);

  useEffect(() => {
    if (liveServer || isDeleted || loadingData || checkedServerId === serverId) return;

    let active = true;

    async function fetchSingleServer() {
      try {
        const res = await apiFetch<{ server: ServerWithMetrics }>(
          `/api/servers/${encodeURIComponent(serverId)}`
        );
        if (!active) return;
        if (res.server) {
          upsertServer(res.server);
          setCachedEntry({ id: serverId, server: res.server });
          setNotFoundServerId((prev) => (prev === serverId ? null : prev));
        } else {
          setNotFoundServerId(serverId);
        }
      } catch {
        if (active) setNotFoundServerId(serverId);
      } finally {
        if (active) setCheckedServerId(serverId);
      }
    }

    void fetchSingleServer();
    return () => {
      active = false;
    };
  }, [liveServer, isDeleted, loadingData, serverId, checkedServerId, upsertServer]);

  const handleConsoleMetricsUpdate = useCallback(
    (m: ServerRuntimeMetrics) => {
      handleMetricsUpdate(serverId, m);
    },
    [handleMetricsUpdate, serverId]
  );

  if (!server) {
    if (isDeleted || loadingData || checkedServerId !== serverId) {
      return <ServerWorkspaceSkeleton tab={activeTab} />;
    }

    return (
      <div className="py-16 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 text-center space-y-3 bg-zinc-50/40 dark:bg-zinc-900/20 max-w-xl mx-auto mt-8">
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {notFound ? 'Server tidak ditemukan' : 'Tidak dapat memuat server'}
        </div>
        <p className="text-xs text-zinc-500">
          Server mungkin sudah dihapus atau Anda tidak memiliki akses ke instance ini.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="h-8 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Kembali ke Daftar Server</span>
          </Link>
        </div>
      </div>
    );
  }

  const encodedId = encodeURIComponent(server.id);
  const allTabs: {
    id: ServerTab;
    href: string;
    label: string;
    permission: ServerPermission;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: 'console',
      href: `/server/${encodedId}`,
      label: 'Console',
      permission: 'console.read',
      icon: Terminal,
    },
    {
      id: 'files',
      href: `/server/${encodedId}/files`,
      label: 'File Manager',
      permission: 'files.read',
      icon: FolderOpen,
    },
    {
      id: 'databases',
      href: `/server/${encodedId}/databases`,
      label: 'Database',
      permission: 'databases.manage',
      icon: Database,
    },
    {
      id: 'backups',
      href: `/server/${encodedId}/backups`,
      label: 'Backup',
      permission: 'backups.manage',
      icon: Archive,
    },
    {
      id: 'schedules',
      href: `/server/${encodedId}/schedules`,
      label: 'Jadwal',
      permission: 'schedules.manage',
      icon: CalendarClock,
    },
    {
      id: 'users',
      href: `/server/${encodedId}/users`,
      label: 'Kolaborator',
      permission: 'users.manage',
      icon: Users,
    },
    {
      id: 'activity',
      href: `/server/${encodedId}/activity`,
      label: 'Aktivitas',
      permission: 'activity.read',
      icon: Activity,
    },
    {
      id: 'settings',
      href: `/server/${encodedId}/settings`,
      label: 'Pengaturan',
      permission: 'settings.manage',
      icon: Settings,
    },
  ];

  const workspaceTabs = allTabs.filter((tab) =>
    hasServerPermission(server.permissions, tab.permission)
  );
  const canAccessActiveTab = hasServerPermission(
    server.permissions,
    TAB_PERMISSION_MAP[activeTab]
  );
  const fallbackTab = workspaceTabs[0];

  const isSuspended = Boolean(server.suspended);
  const canControlPower = hasServerPermission(server.permissions, 'power.control');
  const canSendConsoleInput = hasServerPermission(server.permissions, 'console.write');
  const canWriteFiles = hasServerPermission(server.permissions, 'files.write');
  const canDeleteServer = user.role === 'admin' || server.accessRole !== 'subuser';

  async function handleQuickUnsuspend() {
    setUnsuspending(true);
    try {
      const res = await apiFetch<{ server: ServerWithMetrics }>(
        `/api/servers/${encodeURIComponent(server!.id)}`,
        {
          method: 'PATCH',
          body: wrapTransportBody({ action: 'unsuspend' }),
        }
      );
      handleServerUpdated(res.server);
      void showSuccessToast('Suspend dicabut', res.server.name);
    } catch (err) {
      void showErrorToast(
        'Gagal Mencabut Suspend',
        err instanceof Error ? err.message : 'Tidak dapat mengaktifkan kembali server.'
      );
    } finally {
      setUnsuspending(false);
    }
  }

  const roleLabel =
    server.accessRole === 'subuser'
      ? server.ownerName
        ? `Kolaborator · Pemilik: ${server.ownerName}`
        : 'Kolaborator'
      : server.accessRole === 'admin'
      ? 'Akses Admin'
      : 'Pemilik';

  function copyEndpoint() {
    const endpoint = `127.0.0.1:${server!.port}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(endpoint);
      setCopiedEndpoint(true);
      void showSuccessToast(`Alamat internal ${endpoint} disalin`);
      setTimeout(() => setCopiedEndpoint(false), 1800);
    }
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800/90">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-zinc-500">
            <span className="uppercase">{server.runtime === 'nodejs' ? 'Node.js' : 'Python'}</span>
            <span>·</span>
            <button
              type="button"
              onClick={copyEndpoint}
              title="Salin alamat internal bind"
              className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors cursor-pointer tabular-nums"
            >
              <span>0.0.0.0:{server.port}</span>
              {copiedEndpoint ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3 opacity-65" />
              )}
            </button>
            {server.metrics.pid && (
              <>
                <span>·</span>
                <span className="tabular-nums">PID {server.metrics.pid}</span>
              </>
            )}
            <span>·</span>
            <span>{server.autoRestart ? 'Auto-restart aktif' : 'Manual restart'}</span>
            <span>·</span>
            <span className="text-zinc-600 dark:text-zinc-400">{roleLabel}</span>
            <span>·</span>
            <span className="text-zinc-400 dark:text-zinc-500">ID {server.id.slice(0, 8)}</span>
          </div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight mt-1 text-zinc-900 dark:text-zinc-100 truncate">
            {server.name}
          </h1>
          {server.description && (
            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
              {server.description}
            </p>
          )}
        </div>

        <nav
          aria-label="Tab workspace server"
          className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto shrink-0"
        >
          {workspaceTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <Link
                key={tab.id}
                href={tab.href}
                className={`relative h-8 px-2.5 sm:px-3 rounded-md text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors ${
                  isActive
                    ? 'text-zinc-950 dark:text-zinc-50'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId={`workspace-tab-${server.id}`}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute inset-0 rounded-md bg-white dark:bg-zinc-800 shadow-xs"
                    aria-hidden="true"
                  />
                )}
                <Icon className="w-3.5 h-3.5 relative z-10 shrink-0" />
                <span className="relative z-10">{tab.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {isSuspended && (
        <div className="rounded-lg border border-red-500/35 bg-red-500/5 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldAlert className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs font-semibold text-red-700 dark:text-red-300 flex flex-wrap items-center gap-2">
                <span>SERVER DISUSPEND</span>
                {server.suspendedAt && (
                  <span className="font-mono text-[11px] font-normal text-red-600/80 dark:text-red-400/80">
                    · Sejak {new Date(server.suspendedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
                  </span>
                )}
              </div>
              <p className="text-xs text-red-700/85 dark:text-red-300/85 break-words">
                Alasan: {server.suspendedReason || 'Disuspend oleh administrator'}. Operasi power start/restart, perintah console, perubahan file, database, backup, dan otomasi jadwal diblokir hingga suspend dicabut.
              </p>
            </div>
          </div>
          {user.role === 'admin' && (
            <button
              type="button"
              disabled={unsuspending}
              onClick={() => void handleQuickUnsuspend()}
              className="h-8 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {unsuspending ? 'Memproses...' : 'Cabut Suspend'}
            </button>
          )}
        </div>
      )}

      {!canAccessActiveTab ? (
        <div className="py-14 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 text-center space-y-3 bg-zinc-50/50 dark:bg-zinc-900/30 max-w-xl mx-auto">
          <div className="w-10 h-10 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Izin Akses Dibatasi
          </div>
          <p className="text-xs text-zinc-500 max-w-md mx-auto">
            Peran kolaborator Anda pada server ini tidak memiliki izin{' '}
            <span className="font-mono">{TAB_PERMISSION_MAP[activeTab]}</span> untuk membuka tab ini.
          </p>
          <div className="pt-1">
            <Link
              href={fallbackTab ? fallbackTab.href : '/'}
              className="h-8 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{fallbackTab ? `Ke Tab ${fallbackTab.label}` : 'Kembali ke Daftar Server'}</span>
            </Link>
          </div>
        </div>
      ) : (
        <>
          {activeTab === 'console' && (
            <ServerConsoleTab
              key={server.id}
              server={server}
              isSuspended={isSuspended}
              canControlPower={canControlPower}
              canSendConsoleInput={canSendConsoleInput && !isSuspended}
              canWritePackages={canWriteFiles && !isSuspended}
              onMetricsUpdate={handleConsoleMetricsUpdate}
            />
          )}
          {activeTab === 'files' && (
            <ServerFilesTab
              key={server.id}
              serverId={server.id}
              canWrite={canWriteFiles && !isSuspended}
            />
          )}
          {activeTab === 'databases' && (
            <ServerDatabasesTab
              key={server.id}
              serverId={server.id}
              isSuspended={isSuspended}
            />
          )}
          {activeTab === 'backups' && (
            <ServerBackupsTab
              key={server.id}
              serverId={server.id}
              serverName={server.name}
              canWriteFiles={canWriteFiles && !isSuspended}
              isSuspended={isSuspended}
            />
          )}
          {activeTab === 'schedules' && (
            <ServerSchedulesTab
              key={server.id}
              serverId={server.id}
              isSuspended={isSuspended}
            />
          )}
          {activeTab === 'users' && (
            <ServerUsersTab
              key={server.id}
              serverId={server.id}
              isSuspended={isSuspended}
            />
          )}
          {activeTab === 'activity' && (
            <ServerActivityTab key={server.id} serverId={server.id} />
          )}
          {activeTab === 'settings' && (
            <ServerSettingsTab
              key={server.id}
              server={server}
              isAdmin={user.role === 'admin'}
              canDelete={canDeleteServer}
              onUpdated={handleServerUpdated}
              onDeleted={handleServerDeleted}
            />
          )}
        </>
      )}
    </div>
  );
}
