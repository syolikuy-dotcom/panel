'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  Cpu,
  HardDrive,
  MemoryStick,
  Server,
  Terminal,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { usePanel } from './panel-shell';
import { HostRouteSkeleton } from './skeletons';
import { getStatusDisplayLabel } from '@/lib/console-state';
import type { HostInfo } from '@/lib/types';

interface HostSample {
  idx: number;
  time: string;
  cpu: number;
  ram: number;
}

function formatHostUptime(totalSec: number): string {
  if (totalSec <= 0) return '0m';
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}h ${hrs}j ${mins}m`;
  if (hrs > 0) return `${hrs}j ${mins}m`;
  return `${mins}m`;
}

function clampPct(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((value / max) * 100)));
}

function safeNum(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function formatClockLabel(): string {
  return new Date().toLocaleTimeString('id-ID', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function buildSample(idx: number, info: HostInfo): HostSample {
  return {
    idx,
    time: formatClockLabel(),
    cpu: Number(Math.max(0, Math.min(100, safeNum(info.hostCpuPercent))).toFixed(1)),
    ram: clampPct(info.usedMemoryMb, info.totalMemoryMb),
  };
}

function useChartWidth(ref: React.RefObject<HTMLDivElement | null>, fallback = 520): number {
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 60) {
        setWidth((prev) => (prev === w ? prev : w));
      }
    };

    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(measure);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref]);

  return width;
}

export default function HostResourcesView() {
  const { hostInfo, servers, loadingData, lastHostSnapshotAt, refreshHostInfo } = usePanel();
  const lastSnapshotRef = useRef(lastHostSnapshotAt);
  const hostInfoRef = useRef(hostInfo);
  const sampleIdxRef = useRef(1);
  const chartWrapRef = useRef<HTMLDivElement>(null);
  const chartWidth = useChartWidth(chartWrapRef);

  const [history, setHistory] = useState<HostSample[]>(() =>
    hostInfo ? [buildSample(0, hostInfo)] : []
  );

  useEffect(() => {
    lastSnapshotRef.current = lastHostSnapshotAt;
  }, [lastHostSnapshotAt]);

  useEffect(() => {
    hostInfoRef.current = hostInfo;
  }, [hostInfo]);

  useEffect(() => {
    if (Date.now() - lastSnapshotRef.current >= 2500) {
      void refreshHostInfo();
    }
    const timer = setInterval(() => {
      if (Date.now() - lastSnapshotRef.current >= 3000) {
        void refreshHostInfo();
      }
      const current = hostInfoRef.current;
      if (current) {
        const nextIdx = sampleIdxRef.current;
        sampleIdxRef.current += 1;
        setHistory((prev) => [...prev.slice(-29), buildSample(nextIdx, current)]);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [refreshHostInfo]);

  const chartData = useMemo(() => {
    if (history.length === 0 && hostInfo) {
      const s = buildSample(0, hostInfo);
      return [s, { ...s, idx: 1 }];
    }
    if (history.length === 1) {
      return [history[0], { ...history[0], idx: history[0].idx + 1 }];
    }
    return history;
  }, [history, hostInfo]);

  const sortedServers = useMemo(
    () =>
      [...servers].sort(
        (a, b) =>
          safeNum(b.metrics.memoryMb) - safeNum(a.metrics.memoryMb) ||
          safeNum(b.metrics.cpuPercent) - safeNum(a.metrics.cpuPercent) ||
          a.name.localeCompare(b.name)
      ),
    [servers]
  );

  if (loadingData && !hostInfo) {
    return <HostRouteSkeleton />;
  }

  const memPct = hostInfo ? clampPct(hostInfo.usedMemoryMb, hostInfo.totalMemoryMb) : 0;
  const swapPct = hostInfo && hostInfo.swapTotalMb > 0 ? clampPct(hostInfo.swapUsedMb, hostInfo.swapTotalMb) : 0;
  const diskPct = hostInfo ? clampPct(hostInfo.diskUsedGb, hostInfo.diskTotalGb) : 0;
  const cpuPct = hostInfo ? Math.max(0, Math.min(100, Math.round(hostInfo.hostCpuPercent))) : 0;
  const totalCpuLimit = hostInfo ? Math.max(100, hostInfo.cpuCores * 100) : 100;

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            Resource Host
          </h1>
        </div>
        {hostInfo && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono text-zinc-500">
            <span className="text-zinc-700 dark:text-zinc-300 font-medium">{hostInfo.hostname}</span>
            {hostInfo.primaryIp && (
              <>
                <span>·</span>
                <span>IP {hostInfo.primaryIp}</span>
              </>
            )}
            <span>·</span>
            <span>Uptime {formatHostUptime(hostInfo.uptimeSeconds)}</span>
          </div>
        )}
      </div>

      <section
        aria-label="Resource Host"
        className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 space-y-4"
      >
        <div className="flex items-center gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800 text-xs font-semibold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider">
          <Cpu className="w-4 h-4 text-zinc-500 shrink-0" />
          <span>Ringkasan Sistem &amp; Resource</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 rounded-md p-3 space-y-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-200 shrink-0" />
                <span>Penggunaan CPU</span>
              </span>
              <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                {hostInfo ? `${safeNum(hostInfo.hostCpuPercent).toFixed(1)}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-zinc-900 dark:bg-white transition-all duration-300"
                style={{ width: `${cpuPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
              <span className="truncate">{hostInfo ? `${hostInfo.cpuCores} Cores` : '—'}</span>
              <span className="truncate tabular-nums">
                Load {hostInfo ? `${hostInfo.loadAvg[0]} / ${hostInfo.loadAvg[1]} / ${hostInfo.loadAvg[2]}` : '—'}
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 rounded-md p-3 space-y-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                <MemoryStick className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-200 shrink-0" />
                <span>Memori RAM</span>
              </span>
              <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                {hostInfo ? `${memPct}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-zinc-900 dark:bg-white transition-all duration-300"
                style={{ width: `${memPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
              <span className="truncate tabular-nums">
                {hostInfo ? `${hostInfo.usedMemoryMb} / ${hostInfo.totalMemoryMb} MB` : '—'}
              </span>
              <span className="truncate tabular-nums">
                Bebas {hostInfo ? `${hostInfo.freeMemoryMb} MB` : '—'}
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 rounded-md p-3 space-y-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                <MemoryStick className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-200 shrink-0" />
                <span>Swap Memori</span>
              </span>
              <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                {hostInfo ? (hostInfo.swapTotalMb > 0 ? `${swapPct}%` : '0%') : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-zinc-900 dark:bg-white transition-all duration-300"
                style={{ width: `${swapPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
              <span className="truncate tabular-nums">
                {hostInfo
                  ? hostInfo.swapTotalMb > 0
                    ? `${hostInfo.swapUsedMb} / ${hostInfo.swapTotalMb} MB`
                    : 'Tidak aktif'
                  : '—'}
              </span>
              {hostInfo && hostInfo.swapTotalMb > 0 && (
                <span className="truncate tabular-nums">Bebas {hostInfo.swapFreeMb} MB</span>
              )}
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 rounded-md p-3 space-y-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-200 shrink-0" />
                <span>Penyimpanan Disk</span>
              </span>
              <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                {hostInfo ? `${diskPct}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-zinc-900 dark:bg-white transition-all duration-300"
                style={{ width: `${diskPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
              <span className="truncate tabular-nums">
                {hostInfo ? `${hostInfo.diskUsedGb} / ${hostInfo.diskTotalGb} GB` : '—'}
              </span>
              <span className="truncate tabular-nums">
                Bebas {hostInfo ? `${hostInfo.diskFreeGb} GB` : '—'}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-1">
          <div className="bg-white/70 dark:bg-zinc-950/40 border border-zinc-200/70 dark:border-zinc-800/70 rounded-md p-3 space-y-1.5 min-w-0">
            <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span>Sistem &amp; Prosesor</span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">OS</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right">
                {hostInfo ? hostInfo.osDistro : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Kernel / Arch</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right">
                {hostInfo ? `${hostInfo.kernel} (${hostInfo.arch})` : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Prosesor</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right" title={hostInfo?.cpuModel}>
                {hostInfo ? hostInfo.cpuModel : '—'}
              </span>
            </div>
          </div>

          <div className="bg-white/70 dark:bg-zinc-950/40 border border-zinc-200/70 dark:border-zinc-800/70 rounded-md p-3 space-y-1.5 min-w-0">
            <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span>Alokasi Kuota Panel</span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Memori Aktif</span>
              <span
                className="font-mono text-zinc-800 dark:text-zinc-200 tabular-nums truncate text-right"
                title={
                  hostInfo
                    ? `${hostInfo.allocatedMemoryMb} MB aktif (${safeNum(hostInfo.panelMemoryUsedMb).toFixed(1)} MB RSS) · Sisa ${hostInfo.availableMemoryMb} MB`
                    : undefined
                }
              >
                {hostInfo
                  ? `${safeNum(hostInfo.panelMemoryUsedMb).toFixed(1)} / ${hostInfo.allocatedMemoryMb} MB · Sisa ${hostInfo.availableMemoryMb} MB`
                  : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">CPU Aktif</span>
              <span
                className="font-mono text-zinc-800 dark:text-zinc-200 tabular-nums truncate text-right"
                title={
                  hostInfo
                    ? `${hostInfo.allocatedCpuPercent}% / ${totalCpuLimit}% kuota (${safeNum(hostInfo.panelCpuPercent).toFixed(1)}% terpakai) · Sisa ${hostInfo.availableCpuPercent}%`
                    : undefined
                }
              >
                {hostInfo
                  ? `${hostInfo.allocatedCpuPercent}% / ${totalCpuLimit}% (${safeNum(hostInfo.panelCpuPercent).toFixed(1)}%) · Sisa ${hostInfo.availableCpuPercent}%`
                  : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Kuota Terdaftar</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 tabular-nums truncate text-right">
                {hostInfo
                  ? `${hostInfo.totalAllocatedMemoryMb} MB RAM · ${hostInfo.totalAllocatedCpuPercent}% CPU`
                  : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Instance Aktif</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 tabular-nums truncate text-right">
                {hostInfo ? `${hostInfo.activeServersCount} berjalan / ${hostInfo.totalServersCount} total` : '—'}
              </span>
            </div>
          </div>

          <div className="bg-white/70 dark:bg-zinc-950/40 border border-zinc-200/70 dark:border-zinc-800/70 rounded-md p-3 space-y-1.5 min-w-0">
            <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span>Lingkungan Runtime</span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Node.js / npm</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right">
                {hostInfo ? `${hostInfo.nodeVersion} · npm ${hostInfo.npmVersion || '—'}` : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Python / pip</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right">
                {hostInfo ? `${hostInfo.pythonVersion || '—'} · pip ${hostInfo.pipVersion || '—'}` : '—'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 flex items-center justify-between gap-2">
              <span className="shrink-0 whitespace-nowrap">Platform Host</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate text-right">
                {hostInfo ? hostInfo.platform : '—'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Live Host Telemetry Chart */}
      <section className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider">
            <Activity className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>Telemetri Host Real-Time</span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
            <span className="text-cyan-600 dark:text-cyan-400">
              CPU {hostInfo ? `${safeNum(hostInfo.hostCpuPercent).toFixed(1)}%` : '0%'}
            </span>
            <span className="text-amber-600 dark:text-amber-400">
              RAM {memPct}%
            </span>
          </div>
        </div>

        <div ref={chartWrapRef} className="h-[190px] w-full min-w-0 overflow-hidden select-none">
          <AreaChart
            width={chartWidth}
            height={190}
            data={chartData}
            accessibilityLayer={false}
            margin={{ top: 10, right: 8, left: -12, bottom: 4 }}
          >
            <defs>
              <linearGradient id="hostCpuGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.32} />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="hostRamGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#eab308" stopOpacity={0.28} />
                <stop offset="100%" stopColor="#eab308" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid
              stroke="currentColor"
              className="text-zinc-200 dark:text-zinc-800"
              strokeDasharray="3 3"
              vertical={false}
            />
            <XAxis dataKey="time" hide />
            <YAxis
              domain={[0, 100]}
              ticks={[0, 50, 100]}
              axisLine={false}
              tickLine={false}
              width={44}
              tick={{ fill: '#71717a', fontSize: 11 }}
              tickFormatter={(v) => `${v}%`}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#111318',
                border: '1px solid #27272a',
                borderRadius: '6px',
                fontSize: '11px',
                color: '#e4e4e7',
              }}
              formatter={(value, name) => [
                `${Number(value ?? 0).toFixed(1)}%`,
                name === 'cpu' ? 'CPU Host' : 'RAM Host',
              ]}
            />
            <Area
              type="monotone"
              dataKey="cpu"
              stroke="#06b6d4"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3, fill: '#06b6d4' }}
              fill="url(#hostCpuGrad)"
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="ram"
              stroke="#eab308"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3, fill: '#eab308' }}
              fill="url(#hostRamGrad)"
              isAnimationActive={false}
            />
          </AreaChart>
        </div>
      </section>

      {/* Per-Server Allocation Breakdown */}
      <section className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-3 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
            Rincian Pemakaian per Server
          </div>
          <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
            {sortedServers.length} instance
          </span>
        </div>

        {sortedServers.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            Belum ada server yang terdaftar pada akun Anda.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 text-[11px] font-semibold text-zinc-500">
                  <th className="py-2.5 px-4">Server</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">CPU Terpakai / Kuota</th>
                  <th className="py-2.5 px-4 text-right">Memori / Kuota</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {sortedServers.map((srv) => {
                  const cpu = safeNum(srv.metrics.cpuPercent);
                  const mem = safeNum(srv.metrics.memoryMb);
                  const memRatio = srv.memoryLimitMb > 0 ? Math.min(100, Math.round((mem / srv.memoryLimitMb) * 100)) : 0;
                  const isSuspended = Boolean(srv.suspended);
                  const statusLabel = isSuspended ? 'SUSPENDED' : getStatusDisplayLabel(srv.metrics.status);

                  return (
                    <tr key={srv.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors">
                      <td className="py-2.5 px-4">
                        <Link
                          href={`/server/${encodeURIComponent(srv.id)}`}
                          className="font-semibold text-zinc-900 dark:text-zinc-100 hover:underline block truncate"
                        >
                          {srv.name}
                        </Link>
                        <div className="text-[11px] font-mono text-zinc-500">
                          {srv.runtime === 'nodejs' ? 'Node.js' : 'Python'} · :{srv.port}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] uppercase whitespace-nowrap">
                        <span
                          className={
                            isSuspended
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : srv.metrics.status === 'running'
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : srv.metrics.status === 'error'
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : 'text-zinc-500'
                          }
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-[11px] text-zinc-700 dark:text-zinc-300 tabular-nums whitespace-nowrap">
                        {cpu.toFixed(1)}% / {srv.cpuLimitPercent}%
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 tabular-nums">
                          {mem.toFixed(0)} / {srv.memoryLimitMb} MB ({memRatio}%)
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
