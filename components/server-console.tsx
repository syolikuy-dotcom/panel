'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronsRight,
  Clock,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  Package,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Server,
  Skull,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, buildAuthHeaders } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import { ConsoleLinesSkeleton, ShimmerBlock } from './skeletons';
import JqueryHighlightedText from './console-jquery-highlight';
import { upsertConsoleLineList } from '@/lib/console-stream';
import { connectSseStream } from '@/lib/sse';
import {
  formatNetworkAxisBytes,
  formatNetworkRateLabel,
} from '@/lib/network-stats';
import {
  getConsolePowerPermissions,
  getStatusDisplayLabel,
} from '@/lib/console-state';
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/alerts';
import type {
  ConsoleLine,
  ServerRuntimeMetrics,
  ServerWithMetrics,
} from '@/lib/types';

interface ServerConsoleTabProps {
  server: ServerWithMetrics;
  isSuspended?: boolean;
  canControlPower?: boolean;
  canSendConsoleInput?: boolean;
  canWritePackages?: boolean;
  onMetricsUpdate: (metrics: ServerRuntimeMetrics) => void;
}

interface PackageInspectorData {
  runtime: 'nodejs' | 'python';
  hasManifest: boolean;
  hasNodeModules?: boolean;
  hasVenv?: boolean;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  requirements: string[];
  workspaceStats: {
    fileCount: number;
    totalBytes: number;
  };
}

interface MetricSample {
  idx: number;
  time: string;
  cpu: number;
  ram: number;
  rx: number;
  tx: number;
}

type StreamFilter = 'all' | 'stdout' | 'stderr' | 'system' | 'stdin';

const CHART_MARGIN_DEFAULT = { top: 10, right: 8, left: -4, bottom: 6 };
const CHART_MARGIN_NET = { top: 10, right: 8, left: 2, bottom: 6 };
const CHART_AXIS_TICK = { fill: '#71717a', fontSize: 11 };

const QUICK_STDIN_SNIPPETS = ['help', 'status', 'ping', 'exit'] as const;

function formatCpuAxisTick(val: number): string {
  return `${(Number.isFinite(val) ? val : 0).toFixed(2)}%`;
}

function formatRamAxisTick(val: number): string {
  return `${Math.round(Number.isFinite(val) ? val : 0)}MiB`;
}

function formatNetAxisTick(val: number): string {
  return formatNetworkAxisBytes(Number.isFinite(val) ? val : 0);
}

function safeFinite(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function useMeasuredChartWidth(ref: React.RefObject<HTMLDivElement | null>, fallback = 260): number {
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const updateWidth = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 40) {
        setWidth((prev) => (prev === next ? prev : next));
      }
    };

    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        updateWidth();
      });
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, [ref]);

  return width;
}

function formatDuration(totalSec: number): string {
  if (totalSec <= 0) return '0h 0m 0s';
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${hrs}h ${mins}m ${secs}s`;
}

function formatMemoryValue(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GiB`;
  }
  return `${mb.toFixed(mb > 0 ? 1 : 0)} MiB`;
}

function formatMemoryLimit(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${mb / 1024} GiB`;
  }
  return `${mb} MiB`;
}

function formatTimeLabel(date = new Date()): string {
  return date.toLocaleTimeString('id-ID', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatLineTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '--:--:--';
  return new Date(parsed).toLocaleTimeString('id-ID', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderHighlightedLogText(text: string, defaultClass = ''): React.ReactNode {
  return <JqueryHighlightedText text={text} defaultClass={defaultClass} />;
}

const ConsoleLineRow = React.memo(function ConsoleLineRow({
  line,
  showTimestamp,
}: {
  line: ConsoleLine;
  showTimestamp: boolean;
}) {
  const tsPrefix = showTimestamp ? (
    <span className="text-zinc-600 select-none mr-2 tabular-nums">[{formatLineTime(line.timestamp)}]</span>
  ) : null;

  if (line.stream === 'system') {
    const isCrashBanner =
      line.text.includes('crashed state') ||
      line.text.startsWith('Failed ') ||
      line.text.includes('exceeded allocated memory limit');
    return (
      <div className="whitespace-pre-wrap break-words min-h-5">
        {tsPrefix}
        <span className="text-amber-400/90 select-none font-medium">[cmnty Daemon]: </span>
        {isCrashBanner ? (
          <JqueryHighlightedText text={line.text} defaultClass="text-red-400 font-medium" />
        ) : (
          renderHighlightedLogText(line.text, 'text-zinc-300')
        )}
      </div>
    );
  }
  if (line.stream === 'stdin') {
    return (
      <div className="whitespace-pre-wrap break-words min-h-5 text-zinc-300">
        {tsPrefix}
        <span className="select-none text-emerald-400 font-semibold mr-1.5">&gt;</span>
        {renderHighlightedLogText(line.text.replace(/^>\s*/, ''), 'text-zinc-200')}
      </div>
    );
  }
  if (line.stream === 'stderr') {
    if (/^\[cmnty Daemon\]:?\s*/.test(line.text)) {
      const rest = line.text.replace(/^\[cmnty Daemon\]:?\s*/, '');
      return (
        <div className="whitespace-pre-wrap break-words min-h-5">
          {tsPrefix}
          <span className="text-amber-400/90 select-none font-medium">[cmnty Daemon]: </span>
          {renderHighlightedLogText(rest, 'text-zinc-300')}
        </div>
      );
    }
    return (
      <div className="whitespace-pre-wrap break-words min-h-5">
        {tsPrefix}
        {renderHighlightedLogText(line.text, 'text-zinc-200')}
      </div>
    );
  }
  return (
    <div className="whitespace-pre-wrap break-words min-h-5">
      {tsPrefix}
      {renderHighlightedLogText(line.text, 'text-zinc-200')}
    </div>
  );
});

function loadSavedHistory(serverId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`cmnty_cmd_history_${serverId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 50)
      : [];
  } catch {
    return [];
  }
}

export default function ServerConsoleTab({
  server,
  isSuspended = false,
  canControlPower = true,
  canSendConsoleInput = true,
  canWritePackages = true,
  onMetricsUpdate,
}: ServerConsoleTabProps) {
  const { filesVersionByServer, domainVersions } = usePanel();
  const filesVersion = filesVersionByServer[server.id] || 0;
  const packagesVersion = domainVersions[`server:${server.id}:packages`] || 0;
  const [logs, setLogs] = useState<ConsoleLine[]>([]);
  const [streamMetrics, setStreamMetrics] = useState<ServerRuntimeMetrics | null>(null);
  const metrics = streamMetrics ?? server.metrics;
  const sampleIndexRef = useRef(1);
  const [metricsHistory, setMetricsHistory] = useState<MetricSample[]>(() => [
    {
      idx: 0,
      time: formatTimeLabel(),
      cpu: Number(safeFinite(server.metrics.cpuPercent).toFixed(2)),
      ram: Number(safeFinite(server.metrics.memoryMb).toFixed(1)),
      rx: Math.max(0, Math.round(safeFinite(server.metrics.networkRxBytesPerSec))),
      tx: Math.max(0, Math.round(safeFinite(server.metrics.networkTxBytesPerSec))),
    },
  ]);

  const [command, setCommand] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>(() =>
    typeof window !== 'undefined' ? loadSavedHistory(server.id) : []
  );
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [powerLoading, setPowerLoading] = useState<string | null>(null);
  const [connectingStream, setConnectingStream] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [showTimestamps, setShowTimestamps] = useState(false);
  const [logSearch, setLogSearch] = useState('');
  const [streamFilter, setStreamFilter] = useState<StreamFilter>('all');

  const [pkgData, setPkgData] = useState<PackageInspectorData | null>(null);
  const [pkgLoading, setPkgLoading] = useState(true);
  const [pkgNameInput, setPkgNameInput] = useState('');
  const [pkgBusy, setPkgBusy] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const terminalRef = useRef<HTMLDivElement>(null);
  const commandInputRef = useRef<HTMLInputElement>(null);
  const cpuChartWrapRef = useRef<HTMLDivElement>(null);
  const ramChartWrapRef = useRef<HTMLDivElement>(null);
  const netChartWrapRef = useRef<HTMLDivElement>(null);
  const cpuChartWidth = useMeasuredChartWidth(cpuChartWrapRef);
  const ramChartWidth = useMeasuredChartWidth(ramChartWrapRef);
  const netChartWidth = useMeasuredChartWidth(netChartWrapRef);
  const draftCommandRef = useRef('');
  const onMetricsRef = useRef(onMetricsUpdate);
  const lastStreamMetricsAtRef = useRef<number>(0);
  const [fallbackAnchorMs, setFallbackAnchorMs] = useState<number>(
    () => Date.now() - Math.max(0, server.metrics.uptimeSeconds) * 1000
  );
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    onMetricsRef.current = onMetricsUpdate;
  }, [onMetricsUpdate]);

  const loadPackages = useCallback(
    async (silent = false) => {
      if (!silent) setPkgLoading(true);
      try {
        const res = await apiFetch<PackageInspectorData>(
          `/api/servers/${encodeURIComponent(server.id)}/packages`
        );
        setPkgData(res);
      } catch {
      } finally {
        setPkgLoading(false);
      }
    },
    [server.id]
  );

  useEffect(() => {
    let active = true;
    async function initPkg() {
      try {
        const res = await apiFetch<PackageInspectorData>(
          `/api/servers/${encodeURIComponent(server.id)}/packages`
        );
        if (active) setPkgData(res);
      } catch {
      } finally {
        if (active) setPkgLoading(false);
      }
    }
    void initPkg();
    return () => {
      active = false;
    };
  }, [server.id]);

  useEffect(() => {
    if (filesVersion + packagesVersion <= 0) return;
    const timer = setTimeout(() => {
      void loadPackages(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [filesVersion, packagesVersion, loadPackages]);

  const appendMetricSample = (nextMetrics: ServerRuntimeMetrics) => {
    if (!nextMetrics || typeof nextMetrics !== 'object') return;
    const nextIdx = sampleIndexRef.current;
    sampleIndexRef.current += 1;
    const sample: MetricSample = {
      idx: nextIdx,
      time: formatTimeLabel(),
      cpu: Number(safeFinite(nextMetrics.cpuPercent).toFixed(2)),
      ram: Number(safeFinite(nextMetrics.memoryMb).toFixed(1)),
      rx: Math.max(0, Math.round(safeFinite(nextMetrics.networkRxBytesPerSec))),
      tx: Math.max(0, Math.round(safeFinite(nextMetrics.networkTxBytesPerSec))),
    };
    setMetricsHistory((prev) => [...prev.slice(-29), sample]);
  };

  useEffect(() => {
    let active = true;
    lastStreamMetricsAtRef.current = Date.now();

    const disconnect = connectSseStream({
      url: `/api/servers/${server.id}/console`,
      getHeaders: buildAuthHeaders,
      onActivity: () => {
        if (active) {
          lastStreamMetricsAtRef.current = Date.now();
        }
      },
      onEvent: (eventName, parsed) => {
        if (!active) return;
        lastStreamMetricsAtRef.current = Date.now();
        if (eventName === 'history' && Array.isArray(parsed)) {
          const seen = new Set<string>();
          const unique = (parsed as ConsoleLine[]).filter((item) => {
            if (!item?.id || seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          });
          setLogs(unique);
          setConnectingStream(false);
        } else if (eventName === 'log' || eventName === 'log-update') {
          const nextLine = parsed as ConsoleLine;
          setConnectingStream(false);
          setLogs((prev) => upsertConsoleLineList(prev, nextLine, 400));
        } else if (eventName === 'clear') {
          setLogs([]);
        } else if (eventName === 'metrics' && parsed && typeof parsed === 'object') {
          const nextMetrics = parsed as ServerRuntimeMetrics;
          setStreamMetrics(nextMetrics);
          appendMetricSample(nextMetrics);
          onMetricsRef.current(nextMetrics);
        }
      },
      onHttpError: () => {
        if (active) setConnectingStream(false);
      },
      onConnectionError: () => {
        if (active) setConnectingStream(false);
      },
    });

    const fallbackTimer = setInterval(async () => {
      if (!active) return;
      if (Date.now() - lastStreamMetricsAtRef.current < 2500) return;
      try {
        const res = await apiFetch<{ server: ServerWithMetrics }>(`/api/servers/${server.id}`);
        if (!active || !res.server?.metrics) return;
        setStreamMetrics(res.server.metrics);
        appendMetricSample(res.server.metrics);
        onMetricsRef.current(res.server.metrics);
      } catch {
      }
    }, 2000);

    return () => {
      active = false;
      clearInterval(fallbackTimer);
      disconnect();
    };
  }, [server.id]);

  const filteredLogs = useMemo(() => {
    const query = logSearch.trim().toLowerCase();
    return logs.filter((line) => {
      if (streamFilter !== 'all' && line.stream !== streamFilter) {
        return false;
      }
      if (query && !line.text.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [logs, streamFilter, logSearch]);

  useEffect(() => {
    if (autoScroll && terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [filteredLogs, autoScroll]);

  const suspended = Boolean(isSuspended || server.suspended);
  const powerPerms = getConsolePowerPermissions(metrics.status, Boolean(metrics.awaitingInput));
  const statusDisplayLabel = getStatusDisplayLabel(metrics.status);
  const canSendInput = !suspended && powerPerms.canSendInput && canSendConsoleInput;
  const isMetricsActive =
    metrics.status === 'starting' ||
    metrics.status === 'installing' ||
    metrics.status === 'running' ||
    metrics.status === 'stopping';

  const latestMetricsRef = useRef(metrics);
  useEffect(() => {
    latestMetricsRef.current = metrics;
  }, [metrics]);

  useEffect(() => {
    if (!isMetricsActive) return;
    const tickTimer = setInterval(() => {
      const now = Date.now();
      setLiveNowMs(now);
      if (now - lastStreamMetricsAtRef.current >= 950) {
        lastStreamMetricsAtRef.current = now;
        appendMetricSample(latestMetricsRef.current);
      }
    }, 500);
    return () => clearInterval(tickTimer);
  }, [isMetricsActive]);

  const displayedUptimeSeconds = useMemo(() => {
    if (!isMetricsActive) return 0;
    const anchor =
      metrics.startedAt && Number.isFinite(Date.parse(metrics.startedAt))
        ? Date.parse(metrics.startedAt)
        : fallbackAnchorMs;
    const baseUptime = Math.max(0, safeFinite(metrics.uptimeSeconds));
    return Math.max(0, baseUptime, Math.floor((liveNowMs - anchor) / 1000));
  }, [isMetricsActive, metrics.startedAt, metrics.uptimeSeconds, liveNowMs, fallbackAnchorMs]);

  useEffect(() => {
    if (canSendInput) {
      commandInputRef.current?.focus({ preventScroll: true });
    }
  }, [server.id, canSendInput]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!canSendInput) return;
      const isPasteShortcut =
        (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v';
      if ((e.ctrlKey || e.metaKey || e.altKey) && !isPasteShortcut) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          ((target.tagName === 'BUTTON' || target.tagName === 'A') && e.key === ' '))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], .swal2-container')) {
        return;
      }
      const selection = window.getSelection()?.toString();
      if (selection && selection.length > 0) return;

      if (isPasteShortcut || e.key.length === 1 || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        commandInputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [canSendInput]);

  async function runPowerAction(
    action: 'start' | 'stop' | 'restart' | 'kill'
  ) {
    setPowerLoading(action);
    const previousMetrics = streamMetrics;
    if (action === 'start' || action === 'restart') {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      setFallbackAnchorMs(now);
      setLiveNowMs(now);
      const optimisticStarting: ServerRuntimeMetrics = {
        ...metrics,
        status: 'starting',
        uptimeSeconds: 0,
        startedAt: nowIso,
        networkRxBytesPerSec: 0,
        networkTxBytesPerSec: 0,
        awaitingInput: false,
      };
      setStreamMetrics(optimisticStarting);
      appendMetricSample(optimisticStarting);
      onMetricsRef.current(optimisticStarting);
      lastStreamMetricsAtRef.current = 0;
    }
    try {
      const res = await apiFetch<{ metrics: ServerRuntimeMetrics }>(
        `/api/servers/${server.id}/power`,
        {
          method: 'POST',
          body: wrapTransportBody({ action }),
        }
      );
      setStreamMetrics(res.metrics);
      appendMetricSample(res.metrics);
      onMetricsUpdate(res.metrics);
      const toastMap: Record<typeof action, string> = {
        start: res.metrics.status === 'installing' ? 'Memasang dependensi server...' : 'Server dijalankan',
        restart: 'Server di-restart',
        stop: 'Server dihentikan',
        kill: 'Proses dihentikan paksa',
      };
      if (action === 'start' || action === 'restart') {
        void showSuccessToast(toastMap[action]);
        commandInputRef.current?.focus({ preventScroll: true });
      } else {
        void showInfoToast(toastMap[action]);
      }
    } catch (err) {
      setStreamMetrics(previousMetrics);
      try {
        const fresh = await apiFetch<{ server: ServerWithMetrics }>(`/api/servers/${server.id}`);
        if (fresh.server?.metrics) {
          setStreamMetrics(fresh.server.metrics);
          onMetricsRef.current(fresh.server.metrics);
        }
      } catch {
      }
      void showErrorToast(
        'Gagal Menjalankan Aksi',
        err instanceof Error ? err.message : 'Gagal menjalankan aksi power.'
      );
    } finally {
      setPowerLoading(null);
    }
  }

  async function submitCommandText(cmdText: string) {
    if (!canSendInput) return;

    const isEmptySubmit = !cmdText.trim();
    setCommand('');
    draftCommandRef.current = '';
    setHistoryIndex(-1);
    setAutoScroll(true);

    if (!isEmptySubmit) {
      setCommandHistory((prev) => {
        const next = [cmdText, ...prev.filter((item) => item !== cmdText)].slice(0, 50);
        try {
          window.localStorage.setItem(`cmnty_cmd_history_${server.id}`, JSON.stringify(next));
        } catch {
        }
        return next;
      });
    }

    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }

    try {
      await apiFetch(`/api/servers/${server.id}/console`, {
        method: 'POST',
        body: wrapTransportBody({ command: cmdText }),
      });
    } catch (err) {
      void showErrorToast(
        'Gagal Mengirim Perintah',
        err instanceof Error ? err.message : 'Gagal mengirim perintah ke console.'
      );
    } finally {
      commandInputRef.current?.focus({ preventScroll: true });
    }
  }

  async function handleSendCommand(e: React.FormEvent) {
    e.preventDefault();
    await submitCommandText(command);
  }

  function moveCaretToEnd(value: string) {
    requestAnimationFrame(() => {
      const input = commandInputRef.current;
      if (input) {
        const len = value.length;
        input.setSelectionRange(len, len);
      }
    });
  }

  function handleCommandKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowUp') {
      if (commandHistory.length === 0) return;
      e.preventDefault();
      if (historyIndex === -1) {
        draftCommandRef.current = command;
      }
      const nextIdx = Math.min(commandHistory.length - 1, historyIndex + 1);
      const nextVal = commandHistory[nextIdx];
      setHistoryIndex(nextIdx);
      setCommand(nextVal);
      moveCaretToEnd(nextVal);
    } else if (e.key === 'ArrowDown') {
      if (historyIndex <= -1) return;
      e.preventDefault();
      const nextIdx = historyIndex - 1;
      const nextVal = nextIdx >= 0 ? commandHistory[nextIdx] : draftCommandRef.current;
      setHistoryIndex(nextIdx);
      setCommand(nextVal);
      moveCaretToEnd(nextVal);
    } else if (e.key === 'Escape') {
      setHistoryIndex(-1);
      draftCommandRef.current = '';
      setCommand('');
    }
  }

  async function handlePackageMutation(action: 'install' | 'uninstall', targetName: string) {
    const cleaned = targetName.trim();
    if (!cleaned || !canWritePackages) return;
    setPkgBusy(`${action}:${cleaned}`);
    try {
      await apiFetch(`/api/servers/${encodeURIComponent(server.id)}/packages`, {
        method: 'POST',
        body: wrapTransportBody({ action, packageName: cleaned }),
      });
      if (action === 'install') {
        setPkgNameInput('');
        void showSuccessToast('Paket dipasang', cleaned);
      } else {
        void showInfoToast('Paket dihapus', cleaned);
      }
      await loadPackages(true);
    } catch (err) {
      void showErrorToast(
        action === 'install' ? 'Gagal Memasang Paket' : 'Gagal Menghapus Paket',
        err instanceof Error ? err.message : 'Operasi paket gagal dijalankan.'
      );
    } finally {
      setPkgBusy(null);
    }
  }

  async function handleClearConsole() {
    if (!canSendConsoleInput) return;
    setLogs([]);
    try {
      await apiFetch(`/api/servers/${server.id}/console`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'clear' }),
      });
      void showInfoToast('Console dibersihkan');
    } catch (err) {
      void showErrorToast(
        'Gagal Membersihkan Console',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat membersihkan console.'
      );
    } finally {
      commandInputRef.current?.focus({ preventScroll: true });
    }
  }

  async function handleCopyLogs() {
    const source = filteredLogs.length > 0 ? filteredLogs : logs;
    if (source.length === 0) {
      void showInfoToast('Belum ada log untuk disalin');
      return;
    }
    const text = source
      .map((line) => `[${formatLineTime(line.timestamp)}] [${line.stream}] ${line.text}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      void showSuccessToast('Log disalin ke clipboard', `${source.length} baris log`);
    } catch {
      void showErrorToast('Gagal menyalin log', 'Browser menolak akses clipboard.');
    }
  }

  function handleDownloadLogs() {
    const source = filteredLogs.length > 0 ? filteredLogs : logs;
    if (source.length === 0) {
      void showInfoToast('Belum ada log untuk diunduh');
      return;
    }
    const text = source
      .map((line) => `[${line.timestamp}] [${line.stream}] ${line.text}`)
      .join('\n');
    const blob = new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = server.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    link.href = url;
    link.download = `${safeName || server.id}-console.log`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    void showSuccessToast('File log diunduh', `${source.length} baris`);
  }

  const chartData = useMemo(() => {
    if (metricsHistory.length === 1) {
      return [
        metricsHistory[0],
        { ...metricsHistory[0], idx: metricsHistory[0].idx + 1 },
      ];
    }
    return metricsHistory;
  }, [metricsHistory]);

  const cpuPeak = useMemo(
    () => Math.max(0, ...chartData.map((d) => safeFinite(d.cpu))),
    [chartData]
  );

  const ramPeak = useMemo(
    () => Math.max(0, ...chartData.map((d) => safeFinite(d.ram))),
    [chartData]
  );

  const cpuChartMax = useMemo(() => {
    const peak = Math.max(
      ...chartData.map((d) => (Number.isFinite(d.cpu) ? d.cpu : 0)),
      Number.isFinite(metrics.cpuPercent) ? metrics.cpuPercent : 0,
      0
    );
    if (peak <= 0) return 1;
    if (peak < 1) return Number(Math.max(0.5, peak * 1.5).toFixed(2));
    return Number((peak * 1.25).toFixed(2));
  }, [chartData, metrics.cpuPercent]);

  const cpuChartTicks = useMemo(
    () => Array.from(new Set([0, Number((cpuChartMax / 2).toFixed(2)), cpuChartMax])).sort((a, b) => a - b),
    [cpuChartMax]
  );

  const ramChartMax = useMemo(() => {
    const peak = Math.max(
      ...chartData.map((d) => (Number.isFinite(d.ram) ? d.ram : 0)),
      Number.isFinite(metrics.memoryMb) ? metrics.memoryMb : 0,
      0
    );
    if (peak <= 0) return Math.max(2, server.memoryLimitMb);
    const padded = Math.ceil(peak * 1.2);
    if (peak <= server.memoryLimitMb) {
      return Math.max(2, Math.min(server.memoryLimitMb, Math.max(32, padded)));
    }
    return Math.max(2, padded);
  }, [chartData, metrics.memoryMb, server.memoryLimitMb]);

  const ramChartTicks = useMemo(
    () => Array.from(new Set([0, Math.round(ramChartMax / 2), ramChartMax])).sort((a, b) => a - b),
    [ramChartMax]
  );

  const netChartMax = useMemo(() => {
    const peak = Math.max(
      ...chartData.map((d) => Math.max(Number.isFinite(d.rx) ? d.rx : 0, Number.isFinite(d.tx) ? d.tx : 0)),
      Number.isFinite(metrics.networkRxBytesPerSec) ? metrics.networkRxBytesPerSec : 0,
      Number.isFinite(metrics.networkTxBytesPerSec) ? metrics.networkTxBytesPerSec : 0,
      0
    );
    if (peak <= 0) return 100;
    return Math.max(100, Math.ceil(peak * 1.25));
  }, [chartData, metrics.networkRxBytesPerSec, metrics.networkTxBytesPerSec]);

  const netChartTicks = useMemo(
    () => Array.from(new Set([0, Math.round(netChartMax / 2), netChartMax])).sort((a, b) => a - b),
    [netChartMax]
  );

  function handleTerminalScroll() {
    const el = terminalRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom <= 24;
    if (atBottom && !autoScroll) {
      setAutoScroll(true);
    } else if (!atBottom && autoScroll) {
      setAutoScroll(false);
    }
  }

  function jumpToBottom() {
    setAutoScroll(true);
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }

  const tooltipContentStyle = {
    backgroundColor: '#111318',
    border: '1px solid #27272a',
    borderRadius: '6px',
    fontSize: '11px',
    color: '#e4e4e7',
    padding: '6px 8px',
  };

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-10">
      <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-2.5 sm:p-3 grid grid-cols-4 gap-1.5 sm:gap-2 text-[11px] sm:text-xs">
        <button
          type="button"
          disabled={suspended || !canControlPower || !powerPerms.canStart || powerLoading !== null}
          onClick={() => runPowerAction('start')}
          className="h-8 w-full px-1.5 sm:px-3 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-medium inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:cursor-not-allowed"
        >
          <Play className="w-3 h-3 shrink-0 fill-white text-white" />
          <span>Start</span>
        </button>
        <button
          type="button"
          disabled={suspended || !canControlPower || !powerPerms.canRestart || powerLoading !== null}
          onClick={() => runPowerAction('restart')}
          className="h-8 w-full px-1.5 sm:px-3 rounded bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white font-medium inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:cursor-not-allowed"
        >
          <RotateCw className="w-3 h-3 shrink-0" />
          <span>Restart</span>
        </button>
        <button
          type="button"
          disabled={!canControlPower || !powerPerms.canStop || powerLoading === 'stop' || powerLoading === 'kill'}
          onClick={() => runPowerAction('stop')}
          className="h-8 w-full px-1.5 sm:px-3 rounded bg-zinc-700 hover:bg-zinc-600 disabled:opacity-40 text-white font-medium inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:cursor-not-allowed"
        >
          <Square className="w-3 h-3 shrink-0" />
          <span>Stop</span>
        </button>
        <button
          type="button"
          disabled={!canControlPower || !powerPerms.canKill || powerLoading === 'kill'}
          onClick={() => runPowerAction('kill')}
          className="h-8 w-full px-1.5 sm:px-3 rounded bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-medium inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:cursor-not-allowed"
          title="Kill paksa proses (SIGKILL)"
        >
          <Skull className="w-3 h-3 shrink-0" />
          <span>Kill</span>
        </button>
      </div>

      <div className="bg-[#09090B] border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden flex flex-col">
        <div className="px-3 sm:px-4 py-2 bg-[#111114] border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2.5 text-xs font-mono">
            <span
              className={`font-semibold uppercase text-[11px] ${
                metrics.status === 'running'
                  ? 'text-emerald-400'
                  : metrics.status === 'error'
                  ? 'text-red-400'
                  : powerPerms.isBusy
                  ? 'text-amber-400'
                  : 'text-zinc-400'
              }`}
            >
              {statusDisplayLabel}
            </span>
            <span className="text-zinc-600">·</span>
            <span className="text-[11px] text-zinc-400 tabular-nums">
              {filteredLogs.length === logs.length
                ? `${logs.length} baris`
                : `${filteredLogs.length} / ${logs.length} baris`}
            </span>
          </div>

          <div className="flex items-center flex-wrap gap-1.5 sm:gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setShowTimestamps((v) => !v)}
              title="Tampilkan / sembunyikan timestamp"
              aria-pressed={showTimestamps}
              className={`h-7 px-2 rounded border inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                showTimestamps
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                  : 'border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70'
              }`}
            >
              <Clock className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Waktu</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (autoScroll) {
                  setAutoScroll(false);
                } else {
                  jumpToBottom();
                }
              }}
              title={autoScroll ? 'Jeda auto-scroll' : 'Lanjutkan auto-scroll'}
              aria-pressed={autoScroll}
              className={`h-7 px-2 rounded border inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                !autoScroll
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70'
              }`}
            >
              {autoScroll ? <Pause className="w-3 h-3 shrink-0" /> : <Play className="w-3 h-3 shrink-0" />}
              <span className="hidden sm:inline">{autoScroll ? 'Live' : 'Dijeda'}</span>
            </button>

            <button
              type="button"
              onClick={handleCopyLogs}
              title="Salin log console"
              className="h-7 px-2 rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Salin</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadLogs}
              title="Unduh log (.log)"
              className="h-7 px-2 rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Unduh</span>
            </button>

            {canSendConsoleInput && (
              <button
                type="button"
                onClick={handleClearConsole}
                className="h-7 px-2 rounded border border-zinc-800 text-zinc-400 hover:text-red-300 hover:border-red-500/30 hover:bg-red-500/10 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3 shrink-0" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        {/* Log Search & Stream Filter Bar */}
        <div className="px-3 sm:px-4 py-2 bg-[#0D0E12] border-b border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="relative flex-1 min-w-0 sm:max-w-xs">
            <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Filter teks log console"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="Filter log..."
              className="w-full h-7 pl-7 pr-7 rounded bg-zinc-900/90 border border-zinc-800 text-[11px] font-mono text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600"
            />
            {logSearch && (
              <button
                type="button"
                onClick={() => setLogSearch('')}
                aria-label="Hapus filter log"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div
            className="flex items-center gap-1 overflow-x-auto"
            role="group"
            aria-label="Filter stream log"
          >
            {(
              [
                { id: 'all', label: 'Semua' },
                { id: 'stdout', label: 'Stdout' },
                { id: 'stderr', label: 'Stderr' },
                { id: 'system', label: 'System' },
                { id: 'stdin', label: 'Input' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStreamFilter(f.id)}
                className={`h-6 px-2 rounded text-[11px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  streamFilter === f.id
                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <div
            ref={terminalRef}
            onScroll={handleTerminalScroll}
            onClick={() => {
              if (!canSendInput) return;
              const selected = window.getSelection()?.toString();
              if (!selected) {
                commandInputRef.current?.focus({ preventScroll: true });
              }
            }}
            className="h-[340px] sm:h-[420px] overflow-y-auto overflow-x-hidden p-3 sm:p-4 font-mono text-[12px] leading-5 space-y-0.5 text-zinc-200 bg-[#09090B] cursor-text"
          >
            {connectingStream && logs.length === 0 ? (
              <ConsoleLinesSkeleton />
            ) : logs.length === 0 ? (
              <div className="font-mono whitespace-pre-wrap break-words min-h-5 text-zinc-500">
                <span className="text-amber-400/90 select-none font-medium">[cmnty Daemon]: </span>
                <span>
                  {metrics.status === 'running'
                    ? 'Server marked as running...'
                    : metrics.status === 'installing'
                    ? 'Installing server dependencies...'
                    : metrics.status === 'starting'
                    ? 'Server marked as starting...'
                    : metrics.status === 'stopping'
                    ? 'Server marked as stopping...'
                    : 'Server marked as offline...'}
                </span>
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="font-mono text-zinc-500 py-4 text-center">
                Tidak ada baris log yang cocok dengan filter saat ini.
              </div>
            ) : (
              filteredLogs.map((line) => (
                <ConsoleLineRow key={line.id} line={line} showTimestamp={showTimestamps} />
              ))
            )}
          </div>

          {!autoScroll && filteredLogs.length > 0 && (
            <button
              type="button"
              onClick={jumpToBottom}
              aria-label="Scroll console to bottom"
              className="absolute bottom-3 right-3 h-7 px-2.5 rounded bg-zinc-800/95 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-[11px] font-medium inline-flex items-center gap-1 shadow-md cursor-pointer transition-colors"
            >
              <ArrowDown className="w-3 h-3" />
              <span>Ke Bawah</span>
            </button>
          )}
        </div>

        {canSendInput && (
          <div className="border-t border-zinc-800/70 bg-[#0B0C0F] px-3 sm:px-3.5 py-1.5 flex items-center gap-1.5 overflow-x-auto">
            <span className="text-[10px] font-mono text-zinc-500 shrink-0 mr-1">Quick stdin:</span>
            {QUICK_STDIN_SNIPPETS.map((snippet) => (
              <button
                key={snippet}
                type="button"
                onClick={() => void submitCommandText(snippet)}
                className="h-6 px-2 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 hover:text-zinc-100 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                {snippet}
              </button>
            ))}
          </div>
        )}

        <form
          onSubmit={handleSendCommand}
          onClick={() => {
            if (canSendInput) commandInputRef.current?.focus({ preventScroll: true });
          }}
          className={`group border-t border-zinc-800/90 bg-[#0C0C0E] px-3 sm:px-3.5 h-10 flex items-center gap-2 font-mono text-xs transition-colors ${
            canSendInput ? 'focus-within:bg-[#111114] cursor-text' : 'opacity-60 cursor-not-allowed'
          }`}
        >
          <ChevronsRight
            className={`w-3.5 h-3.5 shrink-0 transition-colors ${
              canSendInput
                ? 'text-zinc-400 group-focus-within:text-amber-400'
                : 'text-zinc-600'
            }`}
          />
          <input
            ref={commandInputRef}
            type="text"
            enterKeyHint="send"
            disabled={!canSendInput}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Input a command"
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              if (historyIndex !== -1) {
                setHistoryIndex(-1);
              }
              draftCommandRef.current = e.target.value;
            }}
            onKeyDown={handleCommandKeyDown}
            placeholder={
              !canSendConsoleInput
                ? 'Izin console.write diperlukan untuk mengirim perintah'
                : canSendInput
                ? 'Kirim input ke console (Enter)...'
                : 'Server offline — jalankan server untuk mengirim input'
            }
            className="flex-1 min-w-0 bg-transparent text-zinc-100 placeholder:text-zinc-600 focus:outline-none disabled:cursor-not-allowed"
          />
          {canSendInput && (
            <button
              type="submit"
              aria-label="Kirim perintah"
              className="h-7 px-2 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
            >
              <Send className="w-3 h-3" />
              <span className="text-[11px] font-sans hidden sm:inline">Kirim</span>
            </button>
          )}
        </form>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3">
          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-2.5 min-w-0">
            <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
              Address
            </div>
            <div className="text-sm sm:text-[15px] font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5 truncate">
              :{server.port}
            </div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-2.5 min-w-0">
            <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
              Uptime
            </div>
            <div className="text-sm sm:text-[15px] font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5 truncate">
              {formatDuration(displayedUptimeSeconds)}
            </div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-2.5 min-w-0">
            <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
              CPU Load
            </div>
            <div className="text-sm sm:text-[15px] font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5 truncate">
              {safeFinite(metrics.cpuPercent).toFixed(2)}%{' '}
              <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                / {server.cpuLimitPercent}%
              </span>
            </div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-2.5 min-w-0">
            <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
              Memory
            </div>
            <div className="text-sm sm:text-[15px] font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5 truncate">
              {formatMemoryValue(safeFinite(metrics.memoryMb))}{' '}
              <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                / {formatMemoryLimit(server.memoryLimitMb)}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                CPU Load
              </h3>
              <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                Peak {cpuPeak.toFixed(2)}%
              </span>
            </div>
            <div
              ref={cpuChartWrapRef}
              className="h-[176px] w-full min-w-0 overflow-hidden select-none"
            >
              <AreaChart
                width={cpuChartWidth}
                height={176}
                data={chartData}
                accessibilityLayer={false}
                margin={CHART_MARGIN_DEFAULT}
              >
                <defs>
                  <linearGradient
                    id={`cpuGrad-${server.id}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.03} />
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
                  domain={[0, cpuChartMax]}
                  ticks={cpuChartTicks}
                  axisLine={false}
                  tickLine={false}
                  width={56}
                  tick={CHART_AXIS_TICK}
                  tickFormatter={formatCpuAxisTick}
                />
                <Tooltip
                  contentStyle={tooltipContentStyle}
                  labelStyle={{ color: '#a1a1aa', marginBottom: 2 }}
                  formatter={(value) => [`${Number(value ?? 0).toFixed(2)}%`, 'CPU']}
                />
                <Area
                  type="monotone"
                  dataKey="cpu"
                  stroke="#06b6d4"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 3, fill: '#06b6d4' }}
                  fill={`url(#cpuGrad-${server.id})`}
                  isAnimationActive={false}
                />
              </AreaChart>
            </div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                Memory
              </h3>
              <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                Peak {Math.round(ramPeak)} MiB
              </span>
            </div>
            <div
              ref={ramChartWrapRef}
              className="h-[176px] w-full min-w-0 overflow-hidden select-none"
            >
              <AreaChart
                width={ramChartWidth}
                height={176}
                data={chartData}
                accessibilityLayer={false}
                margin={CHART_MARGIN_DEFAULT}
              >
                <defs>
                  <linearGradient
                    id={`ramGrad-${server.id}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.03} />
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
                  domain={[0, ramChartMax]}
                  ticks={ramChartTicks}
                  axisLine={false}
                  tickLine={false}
                  width={58}
                  tick={CHART_AXIS_TICK}
                  tickFormatter={formatRamAxisTick}
                />
                <Tooltip
                  contentStyle={tooltipContentStyle}
                  labelStyle={{ color: '#a1a1aa', marginBottom: 2 }}
                  formatter={(value) => [`${Number(value ?? 0).toFixed(1)} MiB`, 'RAM']}
                />
                <Area
                  type="monotone"
                  dataKey="ram"
                  stroke="#06b6d4"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 3, fill: '#06b6d4' }}
                  fill={`url(#ramGrad-${server.id})`}
                  isAnimationActive={false}
                />
              </AreaChart>
            </div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 flex flex-col gap-2 min-w-0 md:col-span-2 lg:col-span-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                Network
              </h3>
              <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                <span
                  className="inline-flex items-center gap-1 text-amber-500 dark:text-amber-400"
                  title="Inbound (Download)"
                >
                  <CloudDownload className="w-3.5 h-3.5 shrink-0" />
                  <span>{formatNetworkRateLabel(safeFinite(metrics.networkRxBytesPerSec))}</span>
                </span>
                <span
                  className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400"
                  title="Outbound (Upload)"
                >
                  <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                  <span>{formatNetworkRateLabel(safeFinite(metrics.networkTxBytesPerSec))}</span>
                </span>
              </div>
            </div>
            <div
              ref={netChartWrapRef}
              className="h-[176px] w-full min-w-0 overflow-hidden select-none"
            >
              <AreaChart
                width={netChartWidth}
                height={176}
                data={chartData}
                accessibilityLayer={false}
                margin={CHART_MARGIN_NET}
              >
                <defs>
                  <linearGradient
                    id={`netRxGrad-${server.id}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#eab308" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#eab308" stopOpacity={0.03} />
                  </linearGradient>
                  <linearGradient
                    id={`netTxGrad-${server.id}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.03} />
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
                  domain={[0, netChartMax]}
                  ticks={netChartTicks}
                  axisLine={false}
                  tickLine={false}
                  width={58}
                  tick={CHART_AXIS_TICK}
                  tickFormatter={formatNetAxisTick}
                />
                <Tooltip
                  contentStyle={tooltipContentStyle}
                  labelStyle={{ color: '#a1a1aa', marginBottom: 2 }}
                  formatter={(value, name) => [
                    formatNetworkRateLabel(Number(value ?? 0)),
                    name === 'rx' ? 'Inbound' : 'Outbound',
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="rx"
                  stroke="#eab308"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 3, fill: '#eab308' }}
                  fill={`url(#netRxGrad-${server.id})`}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="tx"
                  stroke="#06b6d4"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 3, fill: '#06b6d4' }}
                  fill={`url(#netTxGrad-${server.id})`}
                  isAnimationActive={false}
                />
              </AreaChart>
            </div>
          </div>
        </div>

        {/* Runtime Details & Package Manager */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-1">
          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-3 min-w-0">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <Server className="w-3.5 h-3.5 text-zinc-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                  Detail Instance
                </h3>
              </div>
              <span className="text-[11px] font-mono text-zinc-500">
                {server.runtime === 'nodejs' ? 'Node.js' : 'Python'}
              </span>
            </div>

            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 shrink-0">Alamat Bind</dt>
                <dd className="font-mono text-zinc-900 dark:text-zinc-100 flex items-center gap-1 tabular-nums">
                  <span>0.0.0.0:{server.port}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const addr = `127.0.0.1:${server.port}`;
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        void navigator.clipboard.writeText(addr);
                        setCopiedAddr(true);
                        void showSuccessToast('Alamat disalin', addr);
                        setTimeout(() => setCopiedAddr(false), 1600);
                      }
                    }}
                    aria-label="Salin alamat internal"
                    className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
                  >
                    {copiedAddr ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 shrink-0">PID / Exit Code</dt>
                <dd className="font-mono text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {metrics.pid ? `PID ${metrics.pid}` : 'Offline'}
                  {metrics.exitCode !== null ? ` · exit(${metrics.exitCode})` : ''}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 shrink-0">File Workspace</dt>
                <dd className="font-mono text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {pkgData
                    ? `${pkgData.workspaceStats.fileCount} file · ${(
                        pkgData.workspaceStats.totalBytes /
                        (1024 * 1024)
                      ).toFixed(2)} MB`
                    : '—'}
                </dd>
              </div>
              {pkgData && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <dt className="text-zinc-500">Kuota Disk</dt>
                    <dd className="font-mono text-zinc-600 dark:text-zinc-400 tabular-nums">
                      {(pkgData.workspaceStats.totalBytes / (1024 * 1024)).toFixed(2)} / 2048 MB
                    </dd>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        pkgData.workspaceStats.totalBytes / (2048 * 1024 * 1024) > 0.85
                          ? 'bg-red-500'
                          : pkgData.workspaceStats.totalBytes / (2048 * 1024 * 1024) > 0.65
                          ? 'bg-amber-500'
                          : 'bg-cyan-500'
                      }`}
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            pkgData.workspaceStats.totalBytes > 0 ? 1 : 0,
                            (pkgData.workspaceStats.totalBytes / (2048 * 1024 * 1024)) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 shrink-0">Auto-Restart</dt>
                <dd className="font-mono text-zinc-900 dark:text-zinc-100">
                  {server.autoRestart ? 'Aktif' : 'Nonaktif'}
                </dd>
              </div>
              <div className="pt-1.5 border-t border-zinc-200/70 dark:border-zinc-800/70 space-y-1">
                <dt className="text-[11px] text-zinc-500">Perintah Startup</dt>
                <dd className="px-2 py-1.5 rounded bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800 font-mono text-[11px] text-zinc-700 dark:text-zinc-300 break-all">
                  {server.startupCommand}
                </dd>
              </div>
            </dl>
          </div>

          <div className="lg:col-span-2 bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-3.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2 min-w-0">
                <Package className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 truncate">
                  Manajer Paket ({server.runtime === 'nodejs' ? 'npm / package.json' : 'pip / requirements.txt'})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => void loadPackages(false)}
                disabled={pkgLoading || pkgBusy !== null}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${pkgLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {canWritePackages && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePackageMutation('install', pkgNameInput);
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="text"
                  value={pkgNameInput}
                  onChange={(e) => setPkgNameInput(e.target.value)}
                  disabled={pkgBusy !== null}
                  placeholder={
                    server.runtime === 'nodejs'
                      ? 'Pasang paket npm (mis. express, axios@^1.7.0)...'
                      : 'Pasang paket pip (mis. fastapi, requests==2.32.0)...'
                  }
                  className="flex-1 min-w-0 h-8 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
                />
                <button
                  type="submit"
                  disabled={!pkgNameInput.trim() || pkgBusy !== null}
                  className="h-8 px-3.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-40 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>
                    {pkgBusy?.startsWith('install:') ? 'Memasang...' : 'Pasang Paket'}
                  </span>
                </button>
              </form>
            )}

            {pkgLoading ? (
              <div className="space-y-2 py-2">
                <ShimmerBlock className="h-8 w-full rounded" />
                <ShimmerBlock className="h-8 w-full rounded" />
              </div>
            ) : !pkgData ? (
              <div className="text-xs text-zinc-500 py-3">
                Gagal memuat daftar paket workspace.
              </div>
            ) : server.runtime === 'nodejs' ? (
              <div className="space-y-3">
                {Object.keys(pkgData.dependencies).length === 0 &&
                Object.keys(pkgData.devDependencies).length === 0 ? (
                  <div className="text-xs text-zinc-500 py-2">
                    {pkgData.hasManifest
                      ? 'Belum ada dependensi yang tercantum di package.json.'
                      : 'File package.json belum ditemukan — pasang paket untuk membuatnya otomatis.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                    {[
                      ...Object.entries(pkgData.dependencies).map(([k, v]) => ({
                        name: k,
                        version: v,
                        dev: false,
                      })),
                      ...Object.entries(pkgData.devDependencies).map(([k, v]) => ({
                        name: k,
                        version: v,
                        dev: true,
                      })),
                    ].map((dep) => (
                      <div
                        key={`${dep.dev ? 'dev' : 'prod'}-${dep.name}`}
                        className="px-2.5 py-1.5 rounded bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-xs min-w-0"
                      >
                        <div className="min-w-0 flex items-center gap-1.5 font-mono">
                          <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                            {dep.name}
                          </span>
                          <span className="text-[11px] text-zinc-500 shrink-0">
                            {dep.version}
                            {dep.dev ? ' (dev)' : ''}
                          </span>
                        </div>
                        {canWritePackages && (
                          <button
                            type="button"
                            disabled={pkgBusy !== null}
                            onClick={() => void handlePackageMutation('uninstall', dep.name)}
                            title={`Hapus ${dep.name}`}
                            aria-label={`Hapus paket ${dep.name}`}
                            className="w-6 h-6 rounded text-zinc-400 hover:text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {Object.keys(pkgData.scripts).length > 0 && (
                  <div className="pt-2 border-t border-zinc-200/80 dark:border-zinc-800/80 text-[11px] font-mono text-zinc-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-sans text-zinc-500">Scripts:</span>
                    {Object.entries(pkgData.scripts)
                      .slice(0, 5)
                      .map(([k, v]) => (
                        <span key={k} className="truncate max-w-[200px]" title={v}>
                          <strong className="text-zinc-700 dark:text-zinc-300">{k}</strong>: {v}
                        </span>
                      ))}
                  </div>
                )}
              </div>
            ) : pkgData.requirements.length === 0 ? (
              <div className="text-xs text-zinc-500 py-2">
                {pkgData.hasManifest
                  ? 'File requirements.txt masih kosong.'
                  : 'File requirements.txt belum dibuat — pasang paket Python untuk menyinkronkan otomatis.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                {pkgData.requirements.map((reqLine) => {
                  const basePkg = reqLine.split(/[=<>!~\[]/)[0];
                  return (
                    <div
                      key={reqLine}
                      className="px-2.5 py-1.5 rounded bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-xs min-w-0"
                    >
                      <span className="font-mono text-zinc-900 dark:text-zinc-100 truncate">
                        {reqLine}
                      </span>
                      {canWritePackages && (
                        <button
                          type="button"
                          disabled={pkgBusy !== null}
                          onClick={() => void handlePackageMutation('uninstall', basePkg)}
                          title={`Hapus ${basePkg}`}
                          aria-label={`Hapus paket ${basePkg}`}
                          className="w-6 h-6 rounded text-zinc-400 hover:text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
