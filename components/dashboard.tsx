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
  Plus,
  RotateCw,
  Search,
  Server,
  Square,
  Users,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import { DashboardContentSkeleton } from './skeletons';
import { getConsolePowerPermissions, getStatusDisplayLabel } from '@/lib/console-state';
import { formatNetworkRateLabel } from '@/lib/network-stats';
import { hasServerPermission } from '@/lib/permissions';
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/alerts';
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
  const { servers, hostInfo, loadingData, openCreateModal, handleMetricsUpdate } = usePanel();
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
      {/* Fleet Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800/90 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
            Total Instance
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            {fleetSummary.total}
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate tabular-nums">
            {fleetSummary.nodeCount} Node.js · {fleetSummary.pythonCount} Python
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800/90 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
            Status Berjalan
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
            {fleetSummary.running}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5 truncate tabular-nums">
            {Math.max(0, fleetSummary.total - fleetSummary.running)} berhenti
            {fleetSummary.errorCount > 0 ? ` · ${fleetSummary.errorCount} error` : ''}
            {fleetSummary.suspendedCount > 0 ? ` · ${fleetSummary.suspendedCount} suspend` : ''}
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800/90 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
            Beban CPU Gabungan
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            {fleetSummary.totalCpu.toFixed(1)}%
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate tabular-nums">
            {hostInfo
              ? `Host ${hostInfo.hostCpuPercent.toFixed(0)}% · ${hostInfo.cpuCores} vCPU`
              : 'Pemakaian real-time'}
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800/90 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
            Memori RSS Total
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5 truncate">
            {fleetSummary.totalRam.toFixed(0)}{' '}
            <span className="text-xs font-normal text-zinc-500">MB</span>
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate tabular-nums">
            {fleetSummary.totalRamLimit} MB kuota
            {hostInfo ? ` · Host ${hostInfo.freeMemoryMb} MB bebas` : ''}
          </div>
        </div>
      </div>

      {/* Host Runtime Bar */}
      {hostInfo && (
        <div className="px-3.5 py-2.5 rounded-lg bg-zinc-50/80 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono min-w-0">
            <span className="inline-flex items-center gap-1.5 text-zinc-800 dark:text-zinc-200 font-medium">
              <Server className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
              <span className="truncate">{hostInfo.hostname}</span>
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">|</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Cpu className="w-3 h-3 text-zinc-400 shrink-0" />
              {hostInfo.osDistro} ({hostInfo.arch})
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">|</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <HardDrive className="w-3 h-3 text-zinc-400 shrink-0" />
              Disk {hostInfo.diskFreeGb.toFixed(1)} GB bebas / {hostInfo.diskTotalGb.toFixed(1)} GB
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-zinc-500">
            <span>Node {hostInfo.nodeVersion}</span>
            {hostInfo.pythonVersion && <span>Python {hostInfo.pythonVersion}</span>}
            <span>
              Net {formatNetworkRateLabel(fleetSummary.totalRx)} ↓ /{' '}
              {formatNetworkRateLabel(fleetSummary.totalTx)} ↑
            </span>
            <Link
              href="/host"
              className="text-cyan-600 dark:text-cyan-400 hover:underline font-sans font-medium"
            >
              Detail Host →
            </Link>
          </div>
        </div>
      )}

      {/* Filter & View Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 sm:max-w-xs min-w-0">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="Cari server"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama, port, pemilik, command..."
              className="w-full h-9 pl-8 pr-3 rounded-md bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
            />
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-md overflow-x-auto"
            role="group"
            aria-label="Filter runtime server"
          >
            {(['all', 'nodejs', 'python'] as const).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setRuntimeFilter(item)}
                className={`h-7 px-2.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  runtimeFilter === item
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {item === 'all' ? 'Semua' : item === 'nodejs' ? 'Node.js' : 'Python'}
              </button>
            ))}
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-md overflow-x-auto"
            role="group"
            aria-label="Filter status server"
          >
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
                className={`h-7 px-2.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  statusFilter === st.id
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <select
            aria-label="Urutkan server"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="h-9 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-700 dark:text-zinc-300 focus:outline-none focus:border-cyan-600 cursor-pointer"
          >
            <option value="name">Urut: Nama</option>
            <option value="status">Urut: Status</option>
            <option value="cpu">Urut: CPU Tertinggi</option>
            <option value="ram">Urut: RAM Tertinggi</option>
            <option value="port">Urut: Port</option>
          </select>

          <div
            className="flex items-center gap-1 p-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-md"
            role="group"
            aria-label="Mode tampilan"
          >
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Tampilan kartu"
              title="Tampilan Kartu"
              className={`w-7 h-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'grid'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="Tampilan tabel"
              title="Tampilan Tabel"
              className={`w-7 h-7 rounded flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'table'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filteredServers.length === 0 ? (
        <div className="py-16 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 text-center space-y-3 bg-zinc-50/50 dark:bg-zinc-900/25">
          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {servers.length === 0 ? 'Belum ada server yang dibuat' : 'Tidak ada server yang cocok'}
          </div>
          <p className="text-xs text-zinc-500 max-w-sm mx-auto">
            {servers.length === 0
              ? 'Buat server Node.js atau Python baru dengan template siap pakai untuk menjalankan aplikasi secara real-time.'
              : 'Ubah kata kunci pencarian atau filter runtime/status untuk melihat instance Anda.'}
          </p>
          {servers.length === 0 ? (
            <div className="pt-2">
              <button
                type="button"
                onClick={openCreateModal}
                className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Buat Server Pertama</span>
              </button>
            </div>
          ) : (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setRuntimeFilter('all');
                  setStatusFilter('all');
                }}
                className="h-8 px-3.5 rounded-md border border-zinc-300 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Reset Filter
              </button>
            </div>
          )}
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

            const statusColorClass = isSuspended
              ? 'text-red-600 dark:text-red-400'
              : srv.metrics.status === 'running'
              ? 'text-emerald-600 dark:text-emerald-400'
              : srv.metrics.status === 'error'
              ? 'text-red-600 dark:text-red-400'
              : perms.isBusy
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-zinc-500 dark:text-zinc-400';

            return (
              <motion.div
                key={srv.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.16,
                  delay: Math.min(idx * 0.03, 0.18),
                  ease: [0.16, 1, 0.3, 1],
                }}
                whileHover={{ y: -2 }}
              >
                <Link
                  href={`/server/${encodeURIComponent(srv.id)}`}
                  className="group h-full bg-zinc-50/80 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800/90 hover:border-zinc-400 dark:hover:border-zinc-600 rounded-xl p-4 flex flex-col justify-between transition-colors"
                >
                  <div className="space-y-3 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono text-zinc-500">
                          {srv.runtime === 'nodejs' ? (
                            <Box className="w-3 h-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Code2 className="w-3 h-3 shrink-0 text-cyan-600 dark:text-cyan-400" />
                          )}
                          <span>{srv.runtime === 'nodejs' ? 'Node.js' : 'Python'}</span>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={(e) => handleCopyAddress(e, srv)}
                            title="Salin alamat 127.0.0.1"
                            className="inline-flex items-center gap-0.5 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer tabular-nums"
                          >
                            <span>:{srv.port}</span>
                            {copiedId === srv.id ? (
                              <Check className="w-2.5 h-2.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-2.5 h-2.5 opacity-60" />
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
                        <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100 mt-1 truncate">
                          {srv.name}
                        </h3>
                        {srv.accessRole === 'subuser' && (
                          <div className="inline-flex items-center gap-1 text-[11px] text-cyan-600 dark:text-cyan-400 mt-0.5 truncate max-w-full">
                            <Users className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              Kolaborator{srv.ownerName ? ` · Pemilik: ${srv.ownerName}` : ''}
                            </span>
                          </div>
                        )}
                        {srv.description && (
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                            {srv.description}
                          </p>
                        )}
                      </div>

                      <span className={`text-[11px] font-mono font-semibold uppercase shrink-0 ${statusColorClass}`}>
                        {statusText}
                      </span>
                    </div>

                    <div className="px-2.5 py-1.5 rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800/80 font-mono text-[11px] text-zinc-600 dark:text-zinc-400 truncate">
                      {srv.startupCommand}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-500">
                        <span>CPU {cpuVal.toFixed(1)}% / {srv.cpuLimitPercent}%</span>
                        <span>{memVal.toFixed(0)} / {srv.memoryLimitMb} MB</span>
                      </div>
                      <div className="h-1 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full bg-cyan-600 dark:bg-cyan-400 transition-all duration-300"
                          style={{ width: `${memPct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500">
                        <span>
                          Net {formatNetworkRateLabel(netRx)} ↓ / {formatNetworkRateLabel(netTx)} ↑
                        </span>
                        <span>{srv.autoRestart ? 'Auto-restart' : 'Manual'}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-3.5 mt-3.5 border-t border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {isSuspended ? (
                        <span className="text-[11px] font-mono text-red-600 dark:text-red-400">
                          Akses power dikunci (Suspend)
                        </span>
                      ) : !canPower ? (
                        <span className="text-[11px] font-mono text-zinc-400">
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
                              className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                            >
                              <Play className="w-3 h-3 fill-white" />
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
                              className="w-7 h-7 rounded-md border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 inline-flex items-center justify-center cursor-pointer transition-colors"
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
                              className="h-7 px-2.5 rounded-md border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                            >
                              <Square className="w-3 h-3" />
                              <span>Stop</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 group-hover:text-cyan-600 dark:group-hover:text-cyan-400 inline-flex items-center gap-1 transition-colors shrink-0">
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
        <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-[#0C0C0E]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-[11px] font-semibold text-zinc-500">
                  <th className="py-2.5 px-4">Server</th>
                  <th className="py-2.5 px-4">Runtime / Port</th>
                  <th className="py-2.5 px-4 text-right">CPU</th>
                  <th className="py-2.5 px-4 text-right">RAM</th>
                  <th className="py-2.5 px-4 text-right hidden lg:table-cell">Uptime / Net</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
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

                  const statusColorClass = isSuspended
                    ? 'text-red-600 dark:text-red-400'
                    : srv.metrics.status === 'running'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : srv.metrics.status === 'error'
                    ? 'text-red-600 dark:text-red-400'
                    : perms.isBusy
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-zinc-500 dark:text-zinc-400';

                  return (
                    <tr key={srv.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors">
                      <td className="py-2.5 px-4 max-w-[260px]">
                        <Link
                          href={`/server/${encodeURIComponent(srv.id)}`}
                          className="font-semibold text-zinc-900 dark:text-zinc-100 hover:underline block truncate"
                        >
                          {srv.name}
                        </Link>
                        <div className="font-mono text-[11px] text-zinc-500 truncate">
                          {srv.startupCommand}
                        </div>
                        {srv.accessRole === 'subuser' && (
                          <div className="text-[10px] text-cyan-600 dark:text-cyan-400 truncate">
                            Kolaborator{srv.ownerName ? ` · ${srv.ownerName}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap tabular-nums">
                        <div>{srv.runtime === 'nodejs' ? 'Node.js' : 'Python'} · :{srv.port}</div>
                        {srv.metrics.pid && (
                          <div className="text-[10px] text-zinc-400">PID {srv.metrics.pid}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-700 dark:text-zinc-300 text-right whitespace-nowrap tabular-nums">
                        {cpuVal.toFixed(1)}% / {srv.cpuLimitPercent}%
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-700 dark:text-zinc-300 text-right whitespace-nowrap tabular-nums">
                        {memVal.toFixed(0)} / {srv.memoryLimitMb} MB
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-500 text-right whitespace-nowrap tabular-nums hidden lg:table-cell">
                        <div>
                          {srv.metrics.status === 'running'
                            ? formatUptimeShort(srv.metrics.uptimeSeconds)
                            : '—'}
                        </div>
                        <div className="text-[10px] text-zinc-400">
                          {formatNetworkRateLabel(netRx)} / {formatNetworkRateLabel(netTx)}
                        </div>
                      </td>
                      <td className={`py-2.5 px-4 font-mono text-[11px] font-semibold uppercase whitespace-nowrap ${statusColorClass}`}>
                        {statusText}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {!isSuspended && canPower && perms.canStart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'start')}
                              className="h-7 px-2.5 rounded border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>Start</span>
                            </button>
                          )}
                          {!isSuspended && canPower && perms.canRestart && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'restart')}
                              aria-label={`Restart ${srv.name}`}
                              className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer"
                            >
                              <RotateCw className="w-3 h-3" />
                            </button>
                          )}
                          {!isSuspended && canPower && perms.canStop && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={(e) => runQuickPower(e, srv, 'stop')}
                              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Square className="w-3 h-3" />
                              <span>Stop</span>
                            </button>
                          )}
                          <Link
                            href={`/server/${encodeURIComponent(srv.id)}`}
                            className="h-7 px-2.5 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-medium inline-flex items-center"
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
