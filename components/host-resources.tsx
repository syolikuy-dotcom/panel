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
import {
  ZhIconActivity,
  ZhIconBolt,
  ZhIconChart,
  ZhIconServer,
} from './zhaher-icons';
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
    <div className="space-y-6 pb-12 zh-rise">
      {/* Hero Banner */}
      <section className="zh-hero">
        <span className="hs a" aria-hidden="true" />
        <span className="hs b" aria-hidden="true" />
        <span className="hs c" aria-hidden="true" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-[13px] border-[2.5px] border-[var(--ink)] bg-[#fffdf5] text-[#1b1b1b] shadow-[0_2px_0_var(--ink)] grid place-items-center shrink-0">
                <ZhIconChart className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-bold tracking-[-0.02em] truncate">
                  Resource Host
                </h1>
                <p className="text-xs sm:text-sm font-medium opacity-90 truncate">
                  Pemantauan perangkat keras VPS, kapasitas runtime, dan alokasi tiap server
                </p>
              </div>
            </div>
          </div>

          {hostInfo && (
            <div className="grid grid-cols-3 gap-2 sm:gap-2.5 shrink-0">
              <div className="zh-hero-pill min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#5f5439] truncate">
                  Hostname
                </div>
                <div className="font-mono text-xs sm:text-sm font-bold truncate mt-0.5">
                  {hostInfo.hostname}
                </div>
              </div>
              <div className="zh-hero-pill min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#5f5439] truncate">
                  IP Node
                </div>
                <div className="font-mono text-xs sm:text-sm font-bold truncate mt-0.5">
                  {hostInfo.primaryIp || '—'}
                </div>
              </div>
              <div className="zh-hero-pill min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#5f5439] truncate">
                  Uptime
                </div>
                <div className="font-mono text-xs sm:text-sm font-bold truncate mt-0.5 tabular-nums">
                  {formatHostUptime(hostInfo.uptimeSeconds)}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Hardware Meters */}
      <section aria-label="Ringkasan Resource Host" className="space-y-4">
        <div className="zh-sect">
          <ZhIconBolt className="w-4 h-4 shrink-0" />
          <span>Ringkasan Sistem &amp; Resource</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
          <div className="zh-card p-4 space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-bold text-[var(--text)] min-w-0">
                <span className="zh-qi !w-8 !h-8 !rounded-[10px] bg-[var(--sky)]">
                  <Activity className="w-4 h-4" />
                </span>
                <span className="truncate">Penggunaan CPU</span>
              </span>
              <span className="zh-tag sky font-mono tabular-nums">
                {hostInfo ? `${safeNum(hostInfo.hostCpuPercent).toFixed(1)}%` : '—'}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full border-[2px] border-[var(--ink)] bg-[var(--card2)] overflow-hidden">
              <div
                className="h-full bg-[var(--sky)] transition-all duration-300"
                style={{ width: `${cpuPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--dim)]">
              <span className="truncate">{hostInfo ? `${hostInfo.cpuCores} Cores` : '—'}</span>
              <span className="truncate tabular-nums">
                Load {hostInfo ? `${hostInfo.loadAvg[0]} / ${hostInfo.loadAvg[1]} / ${hostInfo.loadAvg[2]}` : '—'}
              </span>
            </div>
          </div>

          <div className="zh-card p-4 space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-bold text-[var(--text)] min-w-0">
                <span className="zh-qi !w-8 !h-8 !rounded-[10px] bg-[rgb(var(--acc))]">
                  <MemoryStick className="w-4 h-4" />
                </span>
                <span className="truncate">Memori RAM</span>
              </span>
              <span className="zh-tag acc font-mono tabular-nums">
                {hostInfo ? `${memPct}%` : '—'}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full border-[2px] border-[var(--ink)] bg-[var(--card2)] overflow-hidden">
              <div
                className="h-full bg-[rgb(var(--acc))] transition-all duration-300"
                style={{ width: `${memPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--dim)]">
              <span className="truncate tabular-nums">
                {hostInfo ? `${hostInfo.usedMemoryMb} / ${hostInfo.totalMemoryMb} MB` : '—'}
              </span>
              <span className="truncate tabular-nums">
                Bebas {hostInfo ? `${hostInfo.freeMemoryMb} MB` : '—'}
              </span>
            </div>
          </div>

          <div className="zh-card p-4 space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-bold text-[var(--text)] min-w-0">
                <span className="zh-qi !w-8 !h-8 !rounded-[10px] bg-[var(--yellow)]">
                  <MemoryStick className="w-4 h-4" />
                </span>
                <span className="truncate">Swap Memori</span>
              </span>
              <span className="zh-tag font-mono tabular-nums">
                {hostInfo ? (hostInfo.swapTotalMb > 0 ? `${swapPct}%` : '0%') : '—'}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full border-[2px] border-[var(--ink)] bg-[var(--card2)] overflow-hidden">
              <div
                className="h-full bg-[var(--yellow)] transition-all duration-300"
                style={{ width: `${swapPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--dim)]">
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

          <div className="zh-card p-4 space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-bold text-[var(--text)] min-w-0">
                <span className="zh-qi !w-8 !h-8 !rounded-[10px] bg-[var(--pink)]">
                  <HardDrive className="w-4 h-4" />
                </span>
                <span className="truncate">Penyimpanan Disk</span>
              </span>
              <span className="zh-tag pink font-mono tabular-nums">
                {hostInfo ? `${diskPct}%` : '—'}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full border-[2px] border-[var(--ink)] bg-[var(--card2)] overflow-hidden">
              <div
                className="h-full bg-[var(--pink)] transition-all duration-300"
                style={{ width: `${diskPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--dim)]">
              <span className="truncate tabular-nums">
                {hostInfo ? `${hostInfo.diskUsedGb} / ${hostInfo.diskTotalGb} GB` : '—'}
              </span>
              <span className="truncate tabular-nums">
                Bebas {hostInfo ? `${hostInfo.diskFreeGb} GB` : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Info Cards with Dashed Key-Value Rows */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
          <div className="zh-card p-4 space-y-2 min-w-0">
            <div className="flex items-center gap-2 font-bold text-xs text-[var(--text)] pb-1">
              <Server className="w-4 h-4 text-[var(--dim)] shrink-0" />
              <span>Sistem &amp; Prosesor</span>
            </div>
            <div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">OS</span>
                <span className="font-mono font-semibold text-[var(--text)] truncate text-right">
                  {hostInfo ? hostInfo.osDistro : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Kernel / Arch</span>
                <span className="font-mono font-semibold text-[var(--text)] truncate text-right">
                  {hostInfo ? `${hostInfo.kernel} (${hostInfo.arch})` : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Prosesor</span>
                <span
                  className="font-mono font-semibold text-[var(--text)] truncate text-right"
                  title={hostInfo?.cpuModel}
                >
                  {hostInfo ? hostInfo.cpuModel : '—'}
                </span>
              </div>
            </div>
          </div>

          <div className="zh-card p-4 space-y-2 min-w-0">
            <div className="flex items-center gap-2 font-bold text-xs text-[var(--text)] pb-1">
              <Cpu className="w-4 h-4 text-[var(--dim)] shrink-0" />
              <span>Alokasi Kuota Panel</span>
            </div>
            <div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Memori Aktif</span>
                <span
                  className="font-mono font-semibold text-[var(--text)] tabular-nums truncate text-right"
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
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">CPU Aktif</span>
                <span
                  className="font-mono font-semibold text-[var(--text)] tabular-nums truncate text-right"
                  title={
                    hostInfo
                      ? `${hostInfo.allocatedCpuPercent}% / ${totalCpuLimit}% kuota (${safeNum(hostInfo.panelCpuPercent).toFixed(1)}% terpakai) · Sisa ${hostInfo.availableCpuPercent}%`
                      : undefined
                  }
                >
                  {hostInfo
                    ? `${hostInfo.allocatedCpuPercent}% / ${totalCpuLimit}% (${safeNum(hostInfo.panelCpuPercent).toFixed(1)}%)`
                    : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Kuota Terdaftar</span>
                <span className="font-mono font-semibold text-[var(--text)] tabular-nums truncate text-right">
                  {hostInfo
                    ? `${hostInfo.totalAllocatedMemoryMb} MB · ${hostInfo.totalAllocatedCpuPercent}% CPU`
                    : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Instance Aktif</span>
                <span className="font-mono font-semibold text-[var(--text)] tabular-nums truncate text-right">
                  {hostInfo ? `${hostInfo.activeServersCount} berjalan / ${hostInfo.totalServersCount} total` : '—'}
                </span>
              </div>
            </div>
          </div>

          <div className="zh-card p-4 space-y-2 min-w-0">
            <div className="flex items-center gap-2 font-bold text-xs text-[var(--text)] pb-1">
              <Terminal className="w-4 h-4 text-[var(--dim)] shrink-0" />
              <span>Lingkungan Runtime</span>
            </div>
            <div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Node.js / npm</span>
                <span className="font-mono font-semibold text-[var(--text)] truncate text-right">
                  {hostInfo ? `${hostInfo.nodeVersion} · npm ${hostInfo.npmVersion || '—'}` : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Python / pip</span>
                <span className="font-mono font-semibold text-[var(--text)] truncate text-right">
                  {hostInfo ? `${hostInfo.pythonVersion || '—'} · pip ${hostInfo.pipVersion || '—'}` : '—'}
                </span>
              </div>
              <div className="zh-kv">
                <span className="text-[var(--dim)] shrink-0">Platform Host</span>
                <span className="font-mono font-semibold text-[var(--text)] truncate text-right">
                  {hostInfo ? hostInfo.platform : '—'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live Host Telemetry Chart */}
      <section className="zh-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text)]">
            <ZhIconActivity className="w-4 h-4 shrink-0" />
            <span>Telemetri Host Real-Time</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
            <span className="zh-tag sky">
              CPU {hostInfo ? `${safeNum(hostInfo.hostCpuPercent).toFixed(1)}%` : '0%'}
            </span>
            <span className="zh-tag">
              RAM {memPct}%
            </span>
          </div>
        </div>

        <div ref={chartWrapRef} className="h-[200px] w-full min-w-0 overflow-hidden select-none">
          <AreaChart
            width={chartWidth}
            height={200}
            data={chartData}
            accessibilityLayer={false}
            margin={{ top: 10, right: 8, left: -12, bottom: 4 }}
          >
            <defs>
              <linearGradient id="hostCpuGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2f8bff" stopOpacity={0.38} />
                <stop offset="100%" stopColor="#2f8bff" stopOpacity={0.04} />
              </linearGradient>
              <linearGradient id="hostRamGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f2c94c" stopOpacity={0.38} />
                <stop offset="100%" stopColor="#f2c94c" stopOpacity={0.04} />
              </linearGradient>
            </defs>
            <CartesianGrid
              stroke="currentColor"
              className="text-[rgb(var(--wpc)/0.14)]"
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
              tick={{ fill: 'var(--dim)', fontSize: 11, fontWeight: 600 }}
              tickFormatter={(v) => `${v}%`}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: 'var(--card)',
                border: '2.5px solid var(--ink)',
                borderRadius: '14px',
                boxShadow: '0 4px 0 var(--ink)',
                fontSize: '12px',
                fontWeight: 700,
                color: 'var(--text)',
              }}
              formatter={(value, name) => [
                `${Number(value ?? 0).toFixed(1)}%`,
                name === 'cpu' ? 'CPU Host' : 'RAM Host',
              ]}
            />
            <Area
              type="monotone"
              dataKey="cpu"
              stroke="#2f8bff"
              strokeWidth={2.5}
              dot={false}
              activeDot={{ r: 4, fill: '#2f8bff', stroke: 'var(--ink)', strokeWidth: 2 }}
              fill="url(#hostCpuGrad)"
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="ram"
              stroke="#e6a800"
              strokeWidth={2.5}
              dot={false}
              activeDot={{ r: 4, fill: '#f2c94c', stroke: 'var(--ink)', strokeWidth: 2 }}
              fill="url(#hostRamGrad)"
              isAnimationActive={false}
            />
          </AreaChart>
        </div>
      </section>

      {/* Per-Server Allocation Breakdown */}
      <section className="zh-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text)]">
            <ZhIconServer className="w-4 h-4 shrink-0" />
            <span>Rincian Pemakaian per Server</span>
          </div>
          <span className="zh-tag card2 font-mono tabular-nums">
            {sortedServers.length} instance
          </span>
        </div>

        {sortedServers.length === 0 ? (
          <div className="p-8 text-center text-xs font-semibold text-[var(--dim)]">
            Belum ada server yang terdaftar pada akun Anda.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b-[2px] border-[var(--ink)] bg-[var(--card2)] text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                  <th className="py-3 px-4">Server</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">CPU Terpakai / Kuota</th>
                  <th className="py-3 px-4 text-right">Memori / Kuota</th>
                </tr>
              </thead>
              <tbody className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
                {sortedServers.map((srv) => {
                  const cpu = safeNum(srv.metrics.cpuPercent);
                  const mem = safeNum(srv.metrics.memoryMb);
                  const memRatio = srv.memoryLimitMb > 0 ? Math.min(100, Math.round((mem / srv.memoryLimitMb) * 100)) : 0;
                  const isSuspended = Boolean(srv.suspended);
                  const statusLabel = isSuspended ? 'SUSPENDED' : getStatusDisplayLabel(srv.metrics.status);

                  return (
                    <tr key={srv.id} className="hover:bg-[var(--card2)] transition-colors">
                      <td className="py-3 px-4">
                        <Link
                          href={`/server/${encodeURIComponent(srv.id)}`}
                          className="font-bold text-sm text-[var(--text)] hover:underline block truncate"
                        >
                          {srv.name}
                        </Link>
                        <div className="text-[11px] font-mono text-[var(--dim)]">
                          {srv.runtime === 'nodejs' ? 'Node.js' : 'Python'} · :{srv.port}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`zh-tag ${
                            isSuspended
                              ? 'red'
                              : srv.metrics.status === 'running'
                              ? 'acc'
                              : srv.metrics.status === 'error'
                              ? 'red'
                              : 'card2'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-xs text-[var(--text)] tabular-nums whitespace-nowrap">
                        {cpu.toFixed(1)}% / {srv.cpuLimitPercent}%
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="font-mono font-semibold text-xs text-[var(--text)] tabular-nums">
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
