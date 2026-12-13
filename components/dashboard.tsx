'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Box,
  Check,
  Code2,
  Copy,
  Cpu,
  HardDrive,
  LayoutGrid,
  List,
  Play,
  RotateCw,
  Square,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import { DashboardContentSkeleton } from './skeletons';
import { getConsolePowerPermissions, getStatusDisplayLabel } from '@/lib/console-state';
import { formatNetworkRateLabel } from '@/lib/network-stats';
import { hasServerPermission } from '@/lib/permissions';
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/alerts';
import {
  ZhIconOwnerBadge,
  ZhIconPlus,
  ZhIconSearch,
  ZhIconServer,
} from './zhaher-icons';
import type { ServerRuntimeMetrics, ServerWithMetrics } from '@/lib/types';

type RuntimeFilter = 'all' | 'nodejs' | 'python';
type StatusFilter = 'all' | 'running' | 'stopped' | 'error' | 'suspended';
type SortKey = 'name' | 'status' | 'cpu' | 'ram' | 'port';
type ViewMode = 'grid' | 'table';

function formatUptimeShort(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}j ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export default function ServersDashboardView() {
  const { user, servers, hostInfo, loadingData, openCreateModal, handleMetricsUpdate } = usePanel();
  const [searchQuery, setSearchQuery] = useState('');
  const [runtimeFilter, setRuntimeFilter] = useState<RuntimeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fleetSummary = useMemo(() => {
    let running = 0;
    let errorCount = 0;
    let suspendedCount = 0;
    let nodeCount = 0;
    let pythonCount = 0;
    let totalCpu = 0;
    let totalRam = 0;
    let totalRamLimit = 0;
    let totalRx = 0;
    let totalTx = 0;
    for (const s of servers) {
      if (s.suspended) suspendedCount += 1;
      if (s.metrics.status === 'running') running += 1;
      if (s.metrics.status === 'error') errorCount += 1;
      if (s.runtime === 'nodejs') nodeCount += 1;
      else pythonCount += 1;
      totalCpu += Number.isFinite(s.metrics.cpuPercent) ? s.metrics.cpuPercent : 0;
      totalRam += Number.isFinite(s.metrics.memoryMb) ? s.metrics.memoryMb : 0;
      totalRamLimit += s.memoryLimitMb;
      totalRx += Number.isFinite(s.metrics.networkRxBytesPerSec) ? s.metrics.networkRxBytesPerSec : 0;
      totalTx += Number.isFinite(s.metrics.networkTxBytesPerSec) ? s.metrics.networkTxBytesPerSec : 0;
    }
    return {
      total: servers.length,
      running,
      errorCount,
      suspendedCount,
      nodeCount,
      pythonCount,
      totalCpu,
      totalRam,
      totalRamLimit,
      totalRx,
      totalTx,
    };
  }, [servers]);

  const filteredServers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = servers.filter((srv) => {
      if (runtimeFilter !== 'all' && srv.runtime !== runtimeFilter) {
        return false;
      }
      if (statusFilter !== 'all') {
        if (statusFilter === 'suspended' && !srv.suspended) return false;
        if (statusFilter === 'running' && srv.metrics.status !== 'running') return false;
        if (statusFilter === 'error' && srv.metrics.status !== 'error') return false;
        if (statusFilter === 'stopped' && srv.metrics.status !== 'stopped') return false;
      }
      if (q) {
        return (
          srv.name.toLowerCase().includes(q) ||
          srv.description.toLowerCase().includes(q) ||
          srv.startupCommand.toLowerCase().includes(q) ||
          String(srv.port).includes(q) ||
          (srv.ownerName && srv.ownerName.toLowerCase().includes(q))
        );
      }
      return true;
    });

    const statusOrder: Record<string, number> = {
      running: 0,
      starting: 1,
      installing: 2,
      stopping: 3,
      error: 4,
      stopped: 5,
    };

    return [...list].sort((a, b) => {
      if (sortBy === 'status') {
        const diff = (statusOrder[a.metrics.status] ?? 9) - (statusOrder[b.metrics.status] ?? 9);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      if (sortBy === 'cpu') {
        return (b.metrics.cpuPercent || 0) - (a.metrics.cpuPercent || 0);
      }
      if (sortBy === 'ram') {
        return (b.metrics.memoryMb || 0) - (a.metrics.memoryMb || 0);
      }
      if (sortBy === 'port') {
        return a.port - b.port;
      }
      return a.name.localeCompare(b.name);
    });
  }, [servers, runtimeFilter, statusFilter, searchQuery, sortBy]);

  async function runQuickPower(
    e: React.MouseEvent,
    srv: ServerWithMetrics,
    action: 'start' | 'restart' | 'stop'
  ) {
    e.preventDefault();
    e.stopPropagation();
    setBusyMap((prev) => ({ ...prev, [srv.id]: true }));
    try {
      const res = await apiFetch<{ metrics: ServerRuntimeMetrics }>(
        `/api/servers/${encodeURIComponent(srv.id)}/power`,
        {
          method: 'POST',
          body: wrapTransportBody({ action }),
        }
      );
      handleMetricsUpdate(srv.id, res.metrics);
      if (action === 'start') {
        void showSuccessToast('Server dijalankan', srv.name);
      } else if (action === 'restart') {
        void showSuccessToast('Server di-restart', srv.name);
      } else {
        void showInfoToast('Server dihentikan', srv.name);
      }
    } catch (err) {
      void showErrorToast(
        'Gagal Menjalankan Aksi',
        err instanceof Error ? err.message : 'Terjadi kesalahan pada proses server.'
      );
    } finally {
      setBusyMap((prev) => ({ ...prev, [srv.id]: false }));
    }
  }

  function handleCopyAddress(e: React.MouseEvent, srv: ServerWithMetrics) {
    e.preventDefault();
    e.stopPropagation();
    const addr = `127.0.0.1:${srv.port}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(addr);
      setCopiedId(srv.id);
      void showSuccessToast('Alamat disalin', addr);
      setTimeout(() => setCopiedId((prev) => (prev === srv.id ? null : prev)), 1600);
    }
  }

  if (loadingData && servers.length === 0) {
    return <DashboardContentSkeleton />;
  }

  return (
    <div className="space-y-5 pb-8">
      {/* Zhaher Hero Banner */}
      <section className="zh-hero zh-rise">
        <span className="hs a" aria-hidden="true" />
        <span className="hs b" aria-hidden="true" />
        <span className="hs c" aria-hidden="true" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="zh-tag">
                {user.role === 'admin' ? 'Administrator' : 'Member Workspace'}
              </span>
              {fleetSummary.suspendedCount > 0 && (
                <span className="zh-tag red">{fleetSummary.suspendedCount} Suspend</span>
              )}
              {fleetSummary.errorCount > 0 && (
                <span className="zh-tag red">{fleetSummary.errorCount} Error</span>
              )}
            </div>
            <h1 className="text-[22px] sm:text-[26px] font-bold tracking-[-0.03em] leading-tight flex items-center gap-2 flex-wrap">
              <span className="zh-wave" aria-hidden="true">👋</span>
              <span className="truncate">Halo, {user.name}</span>
              {user.role === 'admin' && <ZhIconOwnerBadge className="w-5 h-5 shrink-0" />}
            </h1>
            <p className="text-[13px] font-semibold opacity-85 max-w-xl">
              Pantau dan kendalikan instance Node.js serta Python Anda secara real-time dengan latensi rendah.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:gap-2.5 w-full lg:w-auto shrink-0">
            <div className="zh-hero-pill min-w-0 sm:min-w-[92px]">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5f5439]">
                Aktif
              </div>
              <div className="text-[17px] sm:text-[19px] font-bold font-mono tabular-nums mt-0.5">
                {fleetSummary.running}
                <span className="text-xs font-semibold text-[#5f5439]">/{fleetSummary.total}</span>
              </div>
              <div className="text-[10px] font-mono text-[#5f5439] truncate">
                {fleetSummary.nodeCount} Node · {fleetSummary.pythonCount} Py
              </div>
            </div>

            <div className="zh-hero-pill min-w-0 sm:min-w-[92px]">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5f5439]">
                CPU
              </div>
              <div className="text-[17px] sm:text-[19px] font-bold font-mono tabular-nums mt-0.5">
                {fleetSummary.totalCpu.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono text-[#5f5439] truncate">
                {hostInfo ? `Host ${hostInfo.hostCpuPercent.toFixed(0)}%` : 'Live load'}
              </div>
            </div>

            <div className="zh-hero-pill min-w-0 sm:min-w-[92px]">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#5f5439]">
                Memori
              </div>
              <div className="text-[17px] sm:text-[19px] font-bold font-mono tabular-nums mt-0.5">
                {fleetSummary.totalRam.toFixed(0)}
                <span className="text-[11px] font-semibold text-[#5f5439]"> MB</span>
              </div>
              <div className="text-[10px] font-mono text-[#5f5439] truncate">
                Kuota {fleetSummary.totalRamLimit} MB
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Host Runtime Bar */}
      {hostInfo && (
        <div className="zh-card-sm px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px] text-[var(--dim)]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[var(--text)] font-bold">
              <ZhIconServer className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />
              <span className="truncate">{hostInfo.hostname}</span>
            </span>
            <span className="opacity-40">|</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Cpu className="w-3.5 h-3.5 shrink-0" />
              {hostInfo.osDistro} ({hostInfo.arch})
            </span>
            <span className="opacity-40 hidden sm:inline">|</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <HardDrive className="w-3.5 h-3.5 shrink-0" />
              Disk {hostInfo.diskFreeGb.toFixed(1)} / {hostInfo.diskTotalGb.toFixed(1)} GB
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
            <span>Node {hostInfo.nodeVersion}</span>
            {hostInfo.pythonVersion && <span>Py {hostInfo.pythonVersion}</span>}
            <span>
              Net {formatNetworkRateLabel(fleetSummary.totalRx)} ↓ /{' '}
              {formatNetworkRateLabel(fleetSummary.totalTx)} ↑
            </span>
            <Link href="/host" className="zh-btn sec xs">
              Detail Host →
            </Link>
          </div>
        </div>
      )}

      {/* Filter & View Controls */}
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
            <div className="zh-search flex-1 sm:max-w-xs min-w-0">
              <ZhIconSearch className="w-4 h-4 text-[var(--dim)] shrink-0" />
              <input
                type="search"
                aria-label="Cari server"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama, port, pemilik, command..."
              />
            </div>

            <div className="zh-seg overflow-x-auto zh-no-scrollbar max-w-full" role="group" aria-label="Filter runtime server">
              {(['all', 'nodejs', 'python'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setRuntimeFilter(item)}
                  className={runtimeFilter === item ? 'on !min-h-[30px]' : '!min-h-[30px]'}
                >
                  {item === 'all' ? 'Semua' : item === 'nodejs' ? 'Node.js' : 'Python'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
            <select
              aria-label="Urutkan server"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="zh-inp !w-auto !min-h-[40px] !py-1 text-xs font-bold cursor-pointer"
            >
              <option value="name">Urut: Nama</option>
              <option value="status">Urut: Status</option>
              <option value="cpu">Urut: CPU Tertinggi</option>
              <option value="ram">Urut: RAM Tertinggi</option>
              <option value="port">Urut: Port</option>
            </select>

            <div className="zh-seg !p-1" role="group" aria-label="Mode tampilan">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Tampilan kartu"
                title="Tampilan Kartu"
                className={viewMode === 'grid' ? 'on !min-h-[30px] !px-2.5' : '!min-h-[30px] !px-2.5'}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Tampilan tabel"
                title="Tampilan Tabel"
                className={viewMode === 'table' ? 'on !min-h-[30px] !px-2.5' : '!min-h-[30px] !px-2.5'}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto zh-no-scrollbar pb-1" role="group" aria-label="Filter status server">
          {(
            [
              { id: 'all', label: 'Semua Status' },
              { id: 'running', label: 'Running' },
              { id: 'stopped', label: 'Stopped' },
              { id: 'error', label: 'Error' },
              { id: 'suspended', label: 'Suspended' },
            ] as const
          ).map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => setStatusFilter(st.id)}
              className={`zh-chip ${statusFilter === st.id ? 'on' : ''}`}
            >
              {st.label}
            </button>
          ))}
        </div>
      </div>

      {/* Empty State */}
      {filteredServers.length === 0 ? (
        <div className="zh-card-lg py-14 px-5 text-center space-y-3">
          <div className="zh-qi mx-auto !w-12 !h-12 bg-[var(--yellow)] text-[#241a00]">
            <ZhIconServer className="w-6 h-6" />
          </div>
          <div className="text-[16px] font-bold text-[var(--text)]">
            {servers.length === 0 ? 'Belum ada server yang dibuat' : 'Tidak ada server yang cocok'}
          </div>
          <p className="text-[13px] text-[var(--dim)] max-w-md mx-auto">
            {servers.length === 0
              ? 'Buat server Node.js atau Python baru dengan template siap pakai untuk menjalankan aplikasi secara real-time.'
              : 'Ubah kata kunci pencarian atau filter runtime/status untuk melihat instance Anda.'}
          </p>
          <div className="pt-2">
            {servers.length === 0 ? (
              <button type="button" onClick={openCreateModal} className="zh-btn">
                <ZhIconPlus className="w-4 h-4" />
                <span>Buat Server Pertama</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setRuntimeFilter('all');
                  setStatusFilter('all');
                }}
                className="zh-btn sec sm"
              >
                Reset Filter
              </button>
            )}
          </div>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredServers.map((srv, idx) => {
            const isSuspended = Boolean(srv.suspended);
            const statusText = isSuspended ? 'SUSPENDED' : getStatusDisplayLabel(srv.metrics.status);
            const perms = getConsolePowerPermissions(srv.metrics.status, Boolean(srv.metrics.awaitingInput));
            const canPower = hasServerPermission(srv.permissions, 'power.control');
            const rowBusy = Boolean(busyMap[srv.id]);
            const cpuVal = Number.isFinite(srv.metrics.cpuPercent) ? srv.metrics.cpuPercent : 0;
            const memVal = Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0;
            const memPct =
              srv.memoryLimitMb > 0 ? Math.min(100, Math.round((memVal / srv.memoryLimitMb) * 100)) : 0;
            const netRx = Number.isFinite(srv.metrics.networkRxBytesPerSec)
              ? srv.metrics.networkRxBytesPerSec
              : 0;
            const netTx = Number.isFinite(srv.metrics.networkTxBytesPerSec)
              ? srv.metrics.networkTxBytesPerSec
              : 0;

            const statusTagClass = isSuspended
              ? 'zh-tag red'
              : srv.metrics.status === 'running'
              ? 'zh-tag acc'
              : srv.metrics.status === 'error'
              ? 'zh-tag red'
              : perms.isBusy
              ? 'zh-tag'
              : 'zh-tag card2';

            return (
              <motion.div
                key={srv.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.16,
                  delay: Math.min(idx * 0.03, 0.18),
                  ease: [0.22, 1, 0.36, 1],
                }}
              >
                <Link
                  href={`/server/${encodeURIComponent(srv.id)}`}
                  className="zh-row zh-row-interactive group h-full p-4 flex flex-col justify-between"
                >
                  <div className="space-y-3 min-w-0">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className={`zh-qi !w-10 !h-10 ${
                            srv.runtime === 'nodejs'
                              ? 'bg-[rgb(var(--acc))] text-[var(--me-t)]'
                              : 'bg-[var(--sky)] text-[#0b2438]'
                          }`}
                        >
                          {srv.runtime === 'nodejs' ? (
                            <Box className="w-5 h-5" />
                          ) : (
                            <Code2 className="w-5 h-5" />
                          )}
                        </span>

                        <div className="min-w-0">
                          <h3 className="text-[15px] font-bold text-[var(--text)] truncate leading-tight">
                            {srv.name}
                          </h3>
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono text-[var(--dim)] mt-0.5">
                            <span>{srv.runtime === 'nodejs' ? 'Node.js' : 'Python'}</span>
                            <span>·</span>
                            <button
                              type="button"
                              onClick={(e) => handleCopyAddress(e, srv)}
                              title="Salin alamat 127.0.0.1"
                              className="inline-flex items-center gap-0.5 hover:text-[var(--text)] cursor-pointer tabular-nums font-bold"
                            >
                              <span>:{srv.port}</span>
                              {copiedId === srv.id ? (
                                <Check className="w-3 h-3 text-[var(--ok)]" />
                              ) : (
                                <Copy className="w-3 h-3 opacity-70" />
                              )}
                            </button>
                            {srv.metrics.status === 'running' && (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">
                                  {formatUptimeShort(srv.metrics.uptimeSeconds)}
                                </span>
                              </>
                            )}
                            {srv.metrics.pid && (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">PID {srv.metrics.pid}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <span className={`${statusTagClass} shrink-0`}>{statusText}</span>
                    </div>

                    {srv.description && (
                      <p className="text-[12px] text-[var(--dim)] truncate">{srv.description}</p>
                    )}

                    <div className="px-2.5 py-1.5 rounded-[11px] bg-[var(--card2)] border-[2px] border-[var(--ink)] font-mono text-[11px] text-[var(--text)] truncate">
                      {srv.startupCommand}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono font-bold tabular-nums text-[var(--dim)]">
                        <span>
                          CPU {cpuVal.toFixed(1)}% / {srv.cpuLimitPercent}%
                        </span>
                        <span>
                          {memVal.toFixed(0)} / {srv.memoryLimitMb} MB
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-[var(--card2)] border-[2px] border-[var(--ink)] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            memPct > 85 ? 'bg-[var(--red)]' : 'bg-[rgb(var(--acc))]'
                          }`}
                          style={{ width: `${memPct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-[var(--mute)]">
                        <span>
                          Net {formatNetworkRateLabel(netRx)} ↓ / {formatNetworkRateLabel(netTx)} ↑
                        </span>
                        <span>{srv.autoRestart ? 'Auto-restart' : 'Manual'}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 mt-3.5 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.16)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {isSuspended ? (
                        <span className="text-[11px] font-mono font-bold text-[var(--red)]">
                          Power dikunci
                        </span>
                      ) : !canPower ? (
                        <span className="text-[11px] font-mono text-[var(--mute)]">
                          Akses baca-saja
                        </span>
                      ) : (
                        <>
                          {perms.canStart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'start')}
                              aria-label={`Jalankan ${srv.name}`}
                              title="Start"
                              className="zh-btn xs"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>Start</span>
                            </button>
                          )}
                          {perms.canRestart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'restart')}
                              aria-label={`Restart ${srv.name}`}
                              title="Restart"
                              className="zh-btn yellow xs !px-2.5"
                            >
                              <RotateCw className="w-3 h-3" />
                            </button>
                          )}
                          {perms.canStop && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'stop')}
                              aria-label={`Hentikan ${srv.name}`}
                              title="Stop"
                              className="zh-btn sec xs"
                            >
                              <Square className="w-3 h-3" />
                              <span>Stop</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    <span className="text-xs font-bold text-[var(--text)] inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform shrink-0">
                      <span>Console</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </Link>
              </motion.div>
            );
          })}
        </div>
      ) : (
        <div className="zh-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                  <th className="py-3 px-4">Server</th>
                  <th className="py-3 px-4">Runtime / Port</th>
                  <th className="py-3 px-4 text-right">CPU</th>
                  <th className="py-3 px-4 text-right">RAM</th>
                  <th className="py-3 px-4 text-right hidden lg:table-cell">Uptime / Net</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y-[2px] divide-[rgb(var(--wpc)/0.1)]">
                {filteredServers.map((srv) => {
                  const isSuspended = Boolean(srv.suspended);
                  const statusText = isSuspended ? 'SUSPENDED' : getStatusDisplayLabel(srv.metrics.status);
                  const perms = getConsolePowerPermissions(srv.metrics.status, Boolean(srv.metrics.awaitingInput));
                  const canPower = hasServerPermission(srv.permissions, 'power.control');
                  const rowBusy = Boolean(busyMap[srv.id]);
                  const cpuVal = Number.isFinite(srv.metrics.cpuPercent) ? srv.metrics.cpuPercent : 0;
                  const memVal = Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0;
                  const netRx = Number.isFinite(srv.metrics.networkRxBytesPerSec)
                    ? srv.metrics.networkRxBytesPerSec
                    : 0;
                  const netTx = Number.isFinite(srv.metrics.networkTxBytesPerSec)
                    ? srv.metrics.networkTxBytesPerSec
                    : 0;

                  const statusTagClass = isSuspended
                    ? 'zh-tag red'
                    : srv.metrics.status === 'running'
                    ? 'zh-tag acc'
                    : srv.metrics.status === 'error'
                    ? 'zh-tag red'
                    : perms.isBusy
                    ? 'zh-tag'
                    : 'zh-tag card2';

                  return (
                    <tr key={srv.id} className="hover:bg-[var(--card2)]/65 transition-colors">
                      <td className="py-3 px-4 max-w-[260px]">
                        <Link
                          href={`/server/${encodeURIComponent(srv.id)}`}
                          className="font-bold text-[13.5px] text-[var(--text)] hover:underline block truncate"
                        >
                          {srv.name}
                        </Link>
                        <div className="font-mono text-[11px] text-[var(--dim)] truncate">
                          {srv.startupCommand}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11.5px] text-[var(--dim)] whitespace-nowrap tabular-nums">
                        <div className="font-bold text-[var(--text)]">
                          {srv.runtime === 'nodejs' ? 'Node.js' : 'Python'} · :{srv.port}
                        </div>
                        {srv.metrics.pid && (
                          <div className="text-[10.5px] text-[var(--mute)]">PID {srv.metrics.pid}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-[11.5px] text-[var(--text)] text-right whitespace-nowrap tabular-nums">
                        {cpuVal.toFixed(1)}% / {srv.cpuLimitPercent}%
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-[11.5px] text-[var(--text)] text-right whitespace-nowrap tabular-nums">
                        {memVal.toFixed(0)} / {srv.memoryLimitMb} MB
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-[var(--dim)] text-right whitespace-nowrap tabular-nums hidden lg:table-cell">
                        <div>
                          {srv.metrics.status === 'running'
                            ? formatUptimeShort(srv.metrics.uptimeSeconds)
                            : '—'}
                        </div>
                        <div className="text-[10px] text-[var(--mute)]">
                          {formatNetworkRateLabel(netRx)} / {formatNetworkRateLabel(netTx)}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={statusTagClass}>{statusText}</span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {!isSuspended && canPower && perms.canStart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'start')}
                              className="zh-btn xs"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>Start</span>
                            </button>
                          )}
                          {!isSuspended && canPower && perms.canRestart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'restart')}
                              aria-label={`Restart ${srv.name}`}
                              className="zh-btn yellow xs !px-2.5"
                            >
                              <RotateCw className="w-3 h-3" />
                            </button>
                          )}
                          {!isSuspended && canPower && perms.canStop && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'stop')}
                              className="zh-btn sec xs"
                            >
                              <Square className="w-3 h-3" />
                              <span>Stop</span>
                            </button>
                          )}
                          <Link
                            href={`/server/${encodeURIComponent(srv.id)}`}
                            className="zh-btn sec xs"
                          >
                            Buka
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
