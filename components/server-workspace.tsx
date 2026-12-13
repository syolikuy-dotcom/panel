'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, Copy, Lock } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { hasServerPermission } from '@/lib/permissions';
import { showErrorToast, showSuccessToast } from '@/lib/alerts';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel, type ServerTab } from './panel-shell';
import ServerConsoleTab from './server-console';
import ServerFilesTab from './server-files';
import ServerSchedulesTab from './server-schedules';
import ServerActivityTab from './server-activity';
import ServerSettingsTab from './server-settings';
import { ServerWorkspaceSkeleton } from './skeletons';
import {
  ZhIconActivity,
  ZhIconAlert,
  ZhIconClock,
  ZhIconFile,
  ZhIconGear,
  ZhIconTerminal,
} from './zhaher-icons';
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
  schedules: 'schedules.manage',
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
      <div className="zh-card-lg py-14 px-5 text-center space-y-3 max-w-xl mx-auto mt-6">
        <div className="text-[16px] font-bold text-[var(--text)]">
          {notFound ? 'Server tidak ditemukan' : 'Tidak dapat memuat server'}
        </div>
        <p className="text-[13px] text-[var(--dim)]">
          Server mungkin sudah dihapus atau Anda tidak memiliki akses ke instance ini.
        </p>
        <div className="pt-2">
          <Link href="/" className="zh-btn sm">
            <ArrowLeft className="w-4 h-4" />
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
      icon: ZhIconTerminal,
    },
    {
      id: 'files',
      href: `/server/${encodedId}/files`,
      label: 'File Manager',
      permission: 'files.read',
      icon: ZhIconFile,
    },
    {
      id: 'schedules',
      href: `/server/${encodedId}/schedules`,
      label: 'Jadwal',
      permission: 'schedules.manage',
      icon: ZhIconClock,
    },
    {
      id: 'activity',
      href: `/server/${encodedId}/activity`,
      label: 'Aktivitas',
      permission: 'activity.read',
      icon: ZhIconActivity,
    },
    {
      id: 'settings',
      href: `/server/${encodedId}/settings`,
      label: 'Pengaturan',
      permission: 'settings.manage',
      icon: ZhIconGear,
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
  const canDeleteServer = user.role === 'admin' || server.accessRole === 'owner';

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

  const roleLabel = server.accessRole === 'admin' ? 'Akses Admin' : 'Pemilik';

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
    <div className="space-y-5">
      <div className="zh-card p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-[var(--dim)]">
            <span className={server.runtime === 'nodejs' ? 'zh-tag acc' : 'zh-tag sky'}>
              {server.runtime === 'nodejs' ? 'Node.js' : 'Python'}
            </span>
            <button
              type="button"
              onClick={copyEndpoint}
              title="Salin alamat internal bind"
              className="inline-flex items-center gap-1 font-bold text-[var(--text)] hover:underline transition-colors cursor-pointer tabular-nums"
            >
              <span>0.0.0.0:{server.port}</span>
              {copiedEndpoint ? (
                <Check className="w-3 h-3 text-[var(--ok)]" />
              ) : (
                <Copy className="w-3 h-3 opacity-70" />
              )}
            </button>
            {server.metrics.pid && (
              <>
                <span>·</span>
                <span className="tabular-nums">PID {server.metrics.pid}</span>
              </>
            )}
            <span>·</span>
            <span>{server.autoRestart ? 'Auto-restart' : 'Manual'}</span>
            <span>·</span>
            <span className="zh-tag card2">{roleLabel}</span>
            <span className="hidden sm:inline text-[var(--mute)]">#{server.id.slice(0, 8)}</span>
          </div>
          <h1 className="text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[var(--text)] truncate">
            {server.name}
          </h1>
          {server.description && (
            <p className="text-[12.5px] text-[var(--dim)] truncate">{server.description}</p>
          )}
        </div>

        <nav
          aria-label="Tab workspace server"
          className="zh-seg zh-no-scrollbar flex-wrap xl:flex-nowrap !w-full xl:!w-auto max-w-full shrink-0"
        >
          {workspaceTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <Link
                key={tab.id}
                href={tab.href}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-2.5 sm:px-3 rounded-[12px] text-[12px] sm:text-[12.5px] font-bold whitespace-nowrap shrink-0 transition-all ${
                  isActive
                    ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] shadow-[0_2px_0_var(--ink),inset_0_0_0_2px_var(--ink)]'
                    : 'text-[var(--dim)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {isSuspended && (
        <div className="zh-warn flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="zh-qi !w-9 !h-9 bg-[var(--red)] text-white shrink-0">
              <ZhIconAlert className="w-4 h-4" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-bold flex flex-wrap items-center gap-2">
                <span>SERVER DISUSPEND</span>
                {server.suspendedAt && (
                  <span className="font-mono text-[11px] font-semibold opacity-80">
                    · Sejak{' '}
                    {new Date(server.suspendedAt).toLocaleString('id-ID', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </span>
                )}
              </div>
              <p className="text-[12px] break-words">
                Alasan: {server.suspendedReason || 'Disuspend oleh administrator'}. Operasi power start/restart, perintah console, perubahan file, dan otomasi jadwal diblokir hingga suspend dicabut.
              </p>
            </div>
          </div>
          {user.role === 'admin' && (
            <button
              type="button"
              disabled={unsuspending}
              onClick={() => void handleQuickUnsuspend()}
              className="zh-btn red sm shrink-0"
            >
              {unsuspending ? 'Memproses...' : 'Cabut Suspend'}
            </button>
          )}
        </div>
      )}

      {!canAccessActiveTab ? (
        <div className="zh-card-lg py-14 px-5 text-center space-y-3 max-w-xl mx-auto">
          <div className="zh-qi mx-auto !w-11 !h-11 bg-[var(--yellow)] text-[#241a00]">
            <Lock className="w-5 h-5" />
          </div>
          <div className="text-[16px] font-bold text-[var(--text)]">Izin Akses Dibatasi</div>
          <p className="text-[13px] text-[var(--dim)] max-w-md mx-auto">
            Akun Anda tidak memiliki izin{' '}
            <span className="font-mono font-bold">{TAB_PERMISSION_MAP[activeTab]}</span> untuk membuka tab ini.
          </p>
          <div className="pt-1">
            <Link href={fallbackTab ? fallbackTab.href : '/'} className="zh-btn sm">
              <ArrowLeft className="w-4 h-4" />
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
          {activeTab === 'schedules' && (
            <ServerSchedulesTab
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
