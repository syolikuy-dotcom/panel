'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronsRight,
  Clock,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  Pause,
  Play,
  RotateCw,
  Search,
  Send,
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
import { ConsoleLinesSkeleton } from './skeletons';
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
import { ZhIconServer, ZhIconTerminal } from './zhaher-icons';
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
  onMetricsUpdate: (metrics: ServerRuntimeMetrics) => void;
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
const CHART_AXIS_TICK = { fill: 'var(--dim)', fontSize: 11 };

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
    <span className="text-slate-500 select-none mr-2 tabular-nums">[{formatLineTime(line.timestamp)}]</span>
  ) : null;

  if (line.stream === 'system') {
    const isCrashBanner =
      line.text.includes('crashed state') ||
      line.text.startsWith('Failed ') ||
      line.text.includes('exceeded allocated memory limit');
    return (
      <div className="whitespace-pre-wrap break-words min-h-5">
        {tsPrefix}
        <span className="text-amber-300 select-none font-semibold">[WanSpace Daemon]: </span>
        {isCrashBanner ? (
          <JqueryHighlightedText text={line.text} defaultClass="text-rose-400 font-semibold" />
        ) : (
          renderHighlightedLogText(line.text, 'text-slate-200')
        )}
      </div>
    );
  }
  if (line.stream === 'stdin') {
    return (
      <div className="whitespace-pre-wrap break-words min-h-5 text-slate-200">
        {tsPrefix}
        <span className="select-none text-emerald-400 font-bold mr-1.5">&gt;</span>
        {renderHighlightedLogText(line.text.replace(/^>\s*/, ''), 'text-slate-100')}
      </div>
    );
  }
  if (line.stream === 'stderr') {
    if (/^\[(?:cmnty|WanSpace) Daemon\]:?\s*/.test(line.text)) {
      const rest = line.text.replace(/^\[(?:cmnty|WanSpace) Daemon\]:?\s*/, '');
      return (
        <div className="whitespace-pre-wrap break-words min-h-5">
          {tsPrefix}
          <span className="text-amber-300 select-none font-semibold">[WanSpace Daemon]: </span>
          {renderHighlightedLogText(rest, 'text-slate-200')}
        </div>
      );
    }
    return (
      <div className="whitespace-pre-wrap break-words min-h-5">
        {tsPrefix}
        {renderHighlightedLogText(line.text, 'text-slate-200')}
      </div>
    );
  }
  return (
    <div className="whitespace-pre-wrap break-words min-h-5">
      {tsPrefix}
      {renderHighlightedLogText(line.text, 'text-slate-100')}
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
  onMetricsUpdate,
}: ServerConsoleTabProps) {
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

  async function runPowerAction(action: 'start' | 'stop' | 'restart' | 'kill') {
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
    backgroundColor: 'var(--card)',
    border: '2.5px solid var(--ink)',
    borderRadius: '14px',
    fontSize: '11.5px',
    color: 'var(--text)',
    padding: '7px 10px',
    boxShadow: 'var(--sh-s)',
  };

  return (
    <div className="space-y-4 pb-10">
      {/* Power Control Bar */}
      <div className="zh-card p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <button
          type="button"
          disabled={suspended || !canControlPower || !powerPerms.canStart || powerLoading !== null}
          onClick={() => runPowerAction('start')}
          className="zh-btn sm w-full"
        >
          <Play className="w-3.5 h-3.5 shrink-0 fill-current" />
          <span>Start</span>
        </button>
        <button
          type="button"
          disabled={suspended || !canControlPower || !powerPerms.canRestart || powerLoading !== null}
          onClick={() => runPowerAction('restart')}
          className="zh-btn yellow sm w-full"
        >
          <RotateCw className="w-3.5 h-3.5 shrink-0" />
          <span>Restart</span>
        </button>
        <button
          type="button"
          disabled={!canControlPower || !powerPerms.canStop || powerLoading === 'stop' || powerLoading === 'kill'}
          onClick={() => runPowerAction('stop')}
          className="zh-btn sec sm w-full"
        >
          <Square className="w-3.5 h-3.5 shrink-0" />
          <span>Stop</span>
        </button>
        <button
          type="button"
          disabled={!canControlPower || !powerPerms.canKill || powerLoading === 'kill'}
          onClick={() => runPowerAction('kill')}
          className="zh-btn red sm w-full"
          title="Kill paksa proses (SIGKILL)"
        >
          <Skull className="w-3.5 h-3.5 shrink-0" />
          <span>Kill</span>
        </button>
      </div>

      {/* Tactile Midnight Terminal Card */}
      <div className="bg-[#0b1024] border-[2.5px] border-[var(--ink)] rounded-[22px] shadow-[var(--sh-l)] overflow-hidden flex flex-col">
        <div className="px-3.5 sm:px-4 py-2.5 bg-[#151c3b] border-b-[2.5px] border-[var(--ink)] flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2.5 text-xs font-mono">
            <span
              className={`zh-tag ${
                metrics.status === 'running'
                  ? 'acc'
                  : metrics.status === 'error'
                  ? 'red'
                  : powerPerms.isBusy
                  ? ''
                  : 'card2'
              }`}
            >
              {statusDisplayLabel}
            </span>
            <span className="text-[11px] text-slate-300 tabular-nums">
              {filteredLogs.length === logs.length
                ? `${logs.length} baris`
                : `${filteredLogs.length} / ${logs.length} baris`}
            </span>
          </div>

          <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setShowTimestamps((v) => !v)}
              title="Tampilkan / sembunyikan timestamp"
              aria-pressed={showTimestamps}
              className={`h-7 px-2.5 rounded-[10px] border-[2px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                showTimestamps
                  ? 'border-[#070a1a] bg-[rgb(var(--acc))] text-[var(--me-t)]'
                  : 'border-[#070a1a] bg-[#242c58] text-slate-200 hover:bg-[#2d3769]'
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
              className={`h-7 px-2.5 rounded-[10px] border-[2px] border-[#070a1a] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                !autoScroll
                  ? 'bg-[#ffd45e] text-[#241a00]'
                  : 'bg-[#242c58] text-slate-200 hover:bg-[#2d3769]'
              }`}
            >
              {autoScroll ? <Pause className="w-3 h-3 shrink-0" /> : <Play className="w-3 h-3 shrink-0" />}
              <span className="hidden sm:inline">{autoScroll ? 'Live' : 'Dijeda'}</span>
            </button>

            <button
              type="button"
              onClick={handleCopyLogs}
              title="Salin log console"
              className="h-7 px-2.5 rounded-[10px] border-[2px] border-[#070a1a] bg-[#242c58] text-slate-200 hover:bg-[#2d3769] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Salin</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadLogs}
              title="Unduh log (.log)"
              className="h-7 px-2.5 rounded-[10px] border-[2px] border-[#070a1a] bg-[#242c58] text-slate-200 hover:bg-[#2d3769] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Unduh</span>
            </button>

            {canSendConsoleInput && (
              <button
                type="button"
                onClick={handleClearConsole}
                className="h-7 px-2.5 rounded-[10px] border-[2px] border-[#070a1a] bg-[#e5484d] text-white hover:brightness-110 font-bold inline-flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3 shrink-0" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        {/* Log Search & Stream Filter Bar */}
        <div className="px-3.5 sm:px-4 py-2 bg-[#101630] border-b-[2px] border-[#070a1a] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="relative flex-1 min-w-0 sm:max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Filter teks log console"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="Filter log..."
              className="w-full h-8 pl-8 pr-7 rounded-[10px] bg-[#0b1024] border-[2px] border-[#070a1a] text-[11.5px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[rgb(var(--acc))]"
            />
            {logSearch && (
              <button
                type="button"
                onClick={() => setLogSearch('')}
                aria-label="Hapus filter log"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            className="flex items-center gap-1 overflow-x-auto zh-no-scrollbar"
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
                className={`h-7 px-2.5 rounded-[9px] text-[11px] font-mono font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  streamFilter === f.id
                    ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] border-[2px] border-[#070a1a]'
                    : 'text-slate-400 hover:text-white hover:bg-[#1b2247]'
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
            className="h-[340px] sm:h-[420px] overflow-y-auto overflow-x-hidden p-3.5 sm:p-4 font-mono text-[12px] leading-5 space-y-0.5 text-slate-100 bg-[#0b1024] cursor-text"
          >
            {connectingStream && logs.length === 0 ? (
              <ConsoleLinesSkeleton />
            ) : logs.length === 0 ? (
              <div className="font-mono whitespace-pre-wrap break-words min-h-5 text-slate-400">
                <span className="text-amber-300 select-none font-semibold">[WanSpace Daemon]: </span>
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
              <div className="font-mono text-slate-400 py-4 text-center">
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
              className="zh-btn yellow xs absolute bottom-3 right-3"
            >
              <ArrowDown className="w-3 h-3" />
              <span>Ke Bawah</span>
            </button>
          )}
        </div>

        {canSendInput && (
          <div className="border-t-[2px] border-[#070a1a] bg-[#101630] px-3.5 py-2 flex items-center gap-1.5 overflow-x-auto zh-no-scrollbar">
            <span className="text-[10.5px] font-mono font-bold text-slate-400 shrink-0 mr-1">
              Quick stdin:
            </span>
            {QUICK_STDIN_SNIPPETS.map((snippet) => (
              <button
                key={snippet}
                type="button"
                onClick={() => void submitCommandText(snippet)}
                className="h-6 px-2.5 rounded-[8px] bg-[#1b2247] hover:bg-[#2d3769] border border-[#070a1a] text-[11px] font-mono font-bold text-slate-200 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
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
          className={`group border-t-[2.5px] border-[#070a1a] bg-[#151c3b] px-3.5 h-11 flex items-center gap-2 font-mono text-xs transition-colors ${
            canSendInput ? 'focus-within:bg-[#1b2247] cursor-text' : 'opacity-65 cursor-not-allowed'
          }`}
        >
          <ChevronsRight
            className={`w-4 h-4 shrink-0 transition-colors ${
              canSendInput
                ? 'text-slate-400 group-focus-within:text-[#ffd45e]'
                : 'text-slate-500'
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
            className="flex-1 min-w-0 bg-transparent text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:cursor-not-allowed"
          />
          {canSendInput && (
            <button
              type="submit"
              aria-label="Kirim perintah"
              className="h-7 px-2.5 rounded-[9px] bg-[rgb(var(--acc))] text-[var(--me-t)] border-[2px] border-[#070a1a] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-transform active:translate-y-0.5"
            >
              <Send className="w-3 h-3" />
              <span className="text-[11px] font-sans hidden sm:inline">Kirim</span>
            </button>
          )}
        </form>
      </div>

      {/* 4 Live KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="zh-card px-4 py-3 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
            Address
          </div>
          <div className="text-[16px] font-mono font-bold text-[var(--text)] tabular-nums mt-0.5 truncate">
            :{server.port}
          </div>
        </div>

        <div className="zh-card px-4 py-3 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
            Uptime
          </div>
          <div className="text-[16px] font-mono font-bold text-[var(--text)] tabular-nums mt-0.5 truncate">
            {formatDuration(displayedUptimeSeconds)}
          </div>
        </div>

        <div className="zh-card px-4 py-3 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
            CPU Load
          </div>
          <div className="text-[16px] font-mono font-bold text-[var(--text)] tabular-nums mt-0.5 truncate">
            {safeFinite(metrics.cpuPercent).toFixed(2)}%{' '}
            <span className="text-xs font-normal text-[var(--dim)]">
              / {server.cpuLimitPercent}%
            </span>
          </div>
        </div>

        <div className="zh-card px-4 py-3 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
            Memory
          </div>
          <div className="text-[16px] font-mono font-bold text-[var(--text)] tabular-nums mt-0.5 truncate">
            {formatMemoryValue(safeFinite(metrics.memoryMb))}{' '}
            <span className="text-xs font-normal text-[var(--dim)]">
              / {formatMemoryLimit(server.memoryLimitMb)}
            </span>
          </div>
        </div>
      </div>

      {/* 3 Telemetry Charts */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        <div className="zh-card p-4 flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="zh-sect">CPU Load</h3>
            <span className="zh-tag card2 font-mono tabular-nums">Peak {cpuPeak.toFixed(2)}%</span>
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
                <linearGradient id={`cpuGrad-${server.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#1fa65a" stopOpacity={0.38} />
                  <stop offset="100%" stopColor="#1fa65a" stopOpacity={0.04} />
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
                labelStyle={{ color: 'var(--dim)', marginBottom: 2 }}
                formatter={(value) => [`${Number(value ?? 0).toFixed(2)}%`, 'CPU']}
              />
              <Area
                type="monotone"
                dataKey="cpu"
                stroke="#1fa65a"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 3.5, fill: '#1fa65a' }}
                fill={`url(#cpuGrad-${server.id})`}
                isAnimationActive={false}
              />
            </AreaChart>
          </div>
        </div>

        <div className="zh-card p-4 flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="zh-sect">Memory</h3>
            <span className="zh-tag sky font-mono tabular-nums">Peak {Math.round(ramPeak)} MiB</span>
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
                <linearGradient id={`ramGrad-${server.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2f8bff" stopOpacity={0.38} />
                  <stop offset="100%" stopColor="#2f8bff" stopOpacity={0.04} />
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
                labelStyle={{ color: 'var(--dim)', marginBottom: 2 }}
                formatter={(value) => [`${Number(value ?? 0).toFixed(1)} MiB`, 'RAM']}
              />
              <Area
                type="monotone"
                dataKey="ram"
                stroke="#2f8bff"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 3.5, fill: '#2f8bff' }}
                fill={`url(#ramGrad-${server.id})`}
                isAnimationActive={false}
              />
            </AreaChart>
          </div>
        </div>

        <div className="zh-card p-4 flex flex-col gap-2 min-w-0 md:col-span-2 lg:col-span-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="zh-sect">Network</h3>
            <div className="flex items-center gap-3 text-[11px] font-mono font-bold tabular-nums">
              <span className="inline-flex items-center gap-1 text-[var(--yellow)]" title="Inbound (Download)">
                <CloudDownload className="w-3.5 h-3.5 shrink-0" />
                <span>{formatNetworkRateLabel(safeFinite(metrics.networkRxBytesPerSec))}</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--blue)]" title="Outbound (Upload)">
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
                <linearGradient id={`netRxGrad-${server.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f2c94c" stopOpacity={0.38} />
                  <stop offset="100%" stopColor="#f2c94c" stopOpacity={0.04} />
                </linearGradient>
                <linearGradient id={`netTxGrad-${server.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2f8bff" stopOpacity={0.38} />
                  <stop offset="100%" stopColor="#2f8bff" stopOpacity={0.04} />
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
                labelStyle={{ color: 'var(--dim)', marginBottom: 2 }}
                formatter={(value, name) => [
                  formatNetworkRateLabel(Number(value ?? 0)),
                  name === 'rx' ? 'Inbound' : 'Outbound',
                ]}
              />
              <Area
                type="monotone"
                dataKey="rx"
                stroke="#f2c94c"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 3.5, fill: '#f2c94c' }}
                fill={`url(#netRxGrad-${server.id})`}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="tx"
                stroke="#2f8bff"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 3.5, fill: '#2f8bff' }}
                fill={`url(#netTxGrad-${server.id})`}
                isAnimationActive={false}
              />
            </AreaChart>
          </div>
        </div>
      </div>

      {/* Instance Details & Startup Command */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="zh-card p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <div className="flex items-center gap-2.5">
              <span className="zh-qi !w-9 !h-9 bg-[var(--sky)] text-[#0b2438]">
                <ZhIconServer className="w-4 h-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[var(--text)]">Detail Instance</h3>
            </div>
            <span className={server.runtime === 'nodejs' ? 'zh-tag acc' : 'zh-tag sky'}>
              {server.runtime === 'nodejs' ? 'Node.js' : 'Python'}
            </span>
          </div>

          <div>
            <div className="zh-kv">
              <span className="text-[var(--dim)]">Alamat Bind</span>
              <span className="font-mono font-bold text-[var(--text)] flex items-center gap-1.5 tabular-nums">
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
                  className="zh-ib !w-7 !h-7 !rounded-[9px]"
                >
                  {copiedAddr ? (
                    <Check className="w-3.5 h-3.5 text-[var(--ok)]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </span>
            </div>

            <div className="zh-kv">
              <span className="text-[var(--dim)]">PID / Exit Code</span>
              <span className="font-mono font-bold text-[var(--text)] tabular-nums">
                {metrics.pid ? `PID ${metrics.pid}` : 'Offline'}
                {metrics.exitCode !== null ? ` · exit(${metrics.exitCode})` : ''}
              </span>
            </div>

            <div className="zh-kv">
              <span className="text-[var(--dim)]">Batas Resource</span>
              <span className="font-mono font-bold text-[var(--text)] tabular-nums">
                {server.memoryLimitMb} MB RAM · {server.cpuLimitPercent}% CPU
              </span>
            </div>

            <div className="zh-kv">
              <span className="text-[var(--dim)]">Auto-Restart</span>
              <span className={server.autoRestart ? 'zh-tag acc' : 'zh-tag card2'}>
                {server.autoRestart ? 'Aktif' : 'Nonaktif'}
              </span>
            </div>
          </div>
        </div>

        <div className="zh-card p-4 sm:p-5 space-y-3 min-w-0 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
              <div className="flex items-center gap-2.5">
                <span className="zh-qi !w-9 !h-9 bg-[var(--yellow)] text-[#241a00]">
                  <ZhIconTerminal className="w-4 h-4" />
                </span>
                <h3 className="text-[14px] font-bold text-[var(--text)]">Eksekusi &amp; Startup</h3>
              </div>
              <span className="zh-tag card2 font-mono">PORT={server.port}</span>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                Perintah Startup
              </div>
              <div className="px-3 py-2.5 rounded-[13px] bg-[var(--card2)] border-[2px] border-[var(--ink)] font-mono text-[12px] text-[var(--text)] break-all">
                {server.startupCommand}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.14)] text-[11.5px] text-[var(--dim)]">
            {server.runtime === 'nodejs'
              ? 'Dependensi package.json otomatis disiapkan oleh daemon saat server dinyalakan jika belum terpasang.'
              : 'Dependensi requirements.txt otomatis disiapkan ke lingkungan terisolasi oleh daemon saat server dinyalakan.'}
          </div>
        </div>
      </div>
    </div>
  );
}
