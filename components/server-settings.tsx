'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Ban,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Network,
  Plus,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { encodeTransportParam, wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import { getHostCpuOptions, getHostMemoryOptions } from '@/lib/resource-limits';
import { STARTUP_PRESETS } from '@/lib/templates';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import type { ServerWithMetrics } from '@/lib/types';

interface ServerSettingsTabProps {
  server: ServerWithMetrics;
  isAdmin: boolean;
  canDelete?: boolean;
  onUpdated: (server: ServerWithMetrics) => void;
  onDeleted: (serverId: string) => void;
}

interface EnvRow {
  id: string;
  key: string;
  value: string;
}

const RESERVED_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'PYTHONPATH',
]);

function parseEnvFileText(raw: string): EnvRow[] {
  const rows: EnvRow[] = [];
  const lines = (raw || '').replace(/\r\n/g, '\n').split('\n');
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) return;
    const key = trimmed.slice(0, eqIndex).trim();
    if (!key) return;
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    rows.push({ id: `env-${idx}-${key}`, key, value });
  });
  return rows;
}

function serializeEnvRows(rows: EnvRow[]): string {
  const cleaned = rows
    .map((r) => ({ key: r.key.trim().toUpperCase(), value: r.value }))
    .filter((r) => /^[A-Z_][A-Z0-9_]*$/.test(r.key) && !RESERVED_ENV_KEYS.has(r.key));

  return (
    cleaned
      .map((r) => {
        const needsQuotes = /\s|#|"|'/.test(r.value);
        const formatted = needsQuotes
          ? `"${r.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
          : r.value;
        return `${r.key}=${formatted}`;
      })
      .join('\n') + (cleaned.length > 0 ? '\n' : '')
  );
}

export default function ServerSettingsTab({
  server,
  isAdmin,
  canDelete = true,
  onUpdated,
  onDeleted,
}: ServerSettingsTabProps) {
  const { hostInfo, filesVersionByServer } = usePanel();
  const filesVersion = filesVersionByServer[server.id] || 0;

  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description);
  const [startupCommand, setStartupCommand] = useState(server.startupCommand);
  const [autoRestart, setAutoRestart] = useState(server.autoRestart);
  const [portInput, setPortInput] = useState(String(server.port));
  const [memoryLimitMb, setMemoryLimitMb] = useState(server.memoryLimitMb);
  const [cpuLimitPercent, setCpuLimitPercent] = useState(server.cpuLimitPercent);

  const [deleting, setDeleting] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Visual .env Manager state
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [envLoading, setEnvLoading] = useState(true);
  const [envSaving, setEnvSaving] = useState(false);
  const [envDirty, setEnvDirty] = useState(false);
  const envDirtyRef = useRef(false);
  const [revealEnvValues, setRevealEnvValues] = useState(false);
  const envIdCounterRef = useRef(0);

  // Admin Governance state
  const [suspendReasonInput, setSuspendReasonInput] = useState('');
  const [suspendBusy, setSuspendBusy] = useState(false);
  const isSuspended = Boolean(server.suspended);

  useEffect(() => {
    envDirtyRef.current = envDirty;
  }, [envDirty]);

  const memoryOptions = useMemo(
    () => getHostMemoryOptions(hostInfo, server.memoryLimitMb),
    [hostInfo, server.memoryLimitMb]
  );
  const cpuOptions = useMemo(
    () => getHostCpuOptions(hostInfo, server.cpuLimitPercent),
    [hostInfo, server.cpuLimitPercent]
  );

  const lastSavedRef = useRef({
    name: server.name,
    description: server.description,
    startupCommand: server.startupCommand,
    autoRestart: server.autoRestart,
    port: server.port,
    memoryLimitMb: server.memoryLimitMb,
    cpuLimitPercent: server.cpuLimitPercent,
  });

  const localInputsRef = useRef({
    name,
    description,
    startupCommand,
    autoRestart,
    portInput,
    memoryLimitMb,
    cpuLimitPercent,
  });

  useEffect(() => {
    localInputsRef.current = {
      name,
      description,
      startupCommand,
      autoRestart,
      portInput,
      memoryLimitMb,
      cpuLimitPercent,
    };
  }, [name, description, startupCommand, autoRestart, portInput, memoryLimitMb, cpuLimitPercent]);

  useEffect(() => {
    const saved = lastSavedRef.current;
    const local = localInputsRef.current;

    if (local.name === saved.name && server.name !== saved.name) {
      setName(server.name);
    }
    if (local.description === saved.description && server.description !== saved.description) {
      setDescription(server.description);
    }
    if (local.startupCommand === saved.startupCommand && server.startupCommand !== saved.startupCommand) {
      setStartupCommand(server.startupCommand);
    }
    if (local.autoRestart === saved.autoRestart && server.autoRestart !== saved.autoRestart) {
      setAutoRestart(server.autoRestart);
    }
    if (local.portInput === String(saved.port) && server.port !== saved.port) {
      setPortInput(String(server.port));
    }
    if (local.memoryLimitMb === saved.memoryLimitMb && server.memoryLimitMb !== saved.memoryLimitMb) {
      setMemoryLimitMb(server.memoryLimitMb);
    }
    if (local.cpuLimitPercent === saved.cpuLimitPercent && server.cpuLimitPercent !== saved.cpuLimitPercent) {
      setCpuLimitPercent(server.cpuLimitPercent);
    }

    lastSavedRef.current = {
      name: server.name,
      description: server.description,
      startupCommand: server.startupCommand,
      autoRestart: server.autoRestart,
      port: server.port,
      memoryLimitMb: server.memoryLimitMb,
      cpuLimitPercent: server.cpuLimitPercent,
    };
  }, [
    server.name,
    server.description,
    server.startupCommand,
    server.autoRestart,
    server.port,
    server.memoryLimitMb,
    server.cpuLimitPercent,
  ]);

  useEffect(() => {
    let active = true;
    async function loadDotEnv() {
      setEnvLoading(true);
      try {
        const res = await apiFetch<{ content: string }>(
          `/api/servers/${server.id}/files?mode=read&ep=${encodeURIComponent(
            encodeTransportParam('.env')
          )}`
        );
        if (active) {
          setEnvRows(parseEnvFileText(res.content || ''));
          setEnvDirty(false);
        }
      } catch {
        if (active) {
          setEnvRows([]);
          setEnvDirty(false);
        }
      } finally {
        if (active) setEnvLoading(false);
      }
    }
    void loadDotEnv();
    return () => {
      active = false;
    };
  }, [server.id]);

  useEffect(() => {
    if (filesVersion <= 0 || envDirtyRef.current) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ content: string }>(
          `/api/servers/${server.id}/files?mode=read&ep=${encodeURIComponent(
            encodeTransportParam('.env')
          )}`
        );
        if (active && !envDirtyRef.current) {
          setEnvRows(parseEnvFileText(res.content || ''));
        }
      } catch {
        if (active && !envDirtyRef.current) {
          setEnvRows([]);
        }
      }
    }, 80);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [filesVersion, server.id]);

  const onUpdatedRef = useRef(onUpdated);
  useEffect(() => {
    onUpdatedRef.current = onUpdated;
  }, [onUpdated]);

  const trimmedPort = portInput.trim();
  const parsedPort = trimmedPort ? Number(trimmedPort) : server.port;
  const portError =
    isAdmin &&
    trimmedPort !== '' &&
    (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)
      ? 'Port harus berupa angka antara 1024 hingga 65535.'
      : null;

  useEffect(() => {
    if (isSuspended) return;
    const saved = lastSavedRef.current;
    const trimmedName = name.trim();
    const trimmedCmd = startupCommand.trim();
    if (trimmedName.length < 2 || trimmedCmd.length === 0 || portError) {
      return;
    }

    const portChanged = isAdmin && trimmedPort !== '' && parsedPort !== saved.port;
    const memChanged = memoryLimitMb !== saved.memoryLimitMb;
    const cpuChanged = cpuLimitPercent !== saved.cpuLimitPercent;

    const isDirty =
      trimmedName !== saved.name ||
      description !== saved.description ||
      trimmedCmd !== saved.startupCommand ||
      autoRestart !== saved.autoRestart ||
      portChanged ||
      memChanged ||
      cpuChanged;

    if (!isDirty) return;

    const timer = setTimeout(async () => {
      setSaveStatus('saving');
      try {
        const res = await apiFetch<{ server: ServerWithMetrics }>(
          `/api/servers/${server.id}`,
          {
            method: 'PATCH',
            body: wrapTransportBody({
              name: trimmedName,
              description,
              startupCommand: trimmedCmd,
              autoRestart,
              memoryLimitMb,
              cpuLimitPercent,
              ...(portChanged ? { port: parsedPort } : {}),
            }),
          }
        );
        lastSavedRef.current = {
          name: res.server.name,
          description: res.server.description,
          startupCommand: res.server.startupCommand,
          autoRestart: res.server.autoRestart,
          port: res.server.port,
          memoryLimitMb: res.server.memoryLimitMb,
          cpuLimitPercent: res.server.cpuLimitPercent,
        };
        setSaveError(null);
        setSaveStatus('saved');
        onUpdatedRef.current(res.server);
      } catch (err) {
        setSaveStatus('idle');
        setSaveError(err instanceof Error ? err.message : 'Gagal menyimpan perubahan.');
      }
    }, 800);

    return () => clearTimeout(timer);
  }, [
    name,
    description,
    startupCommand,
    autoRestart,
    memoryLimitMb,
    cpuLimitPercent,
    isAdmin,
    trimmedPort,
    parsedPort,
    portError,
    server.id,
    isSuspended,
  ]);

  function addEnvRow() {
    if (isSuspended) return;
    envIdCounterRef.current += 1;
    setEnvRows((prev) => [
      ...prev,
      { id: `new-env-${envIdCounterRef.current}`, key: '', value: '' },
    ]);
    setEnvDirty(true);
  }

  function updateEnvRow(id: string, field: 'key' | 'value', nextVal: string) {
    if (isSuspended) return;
    setEnvRows((prev) =>
      prev.map((row) =>
        row.id === id
          ? {
              ...row,
              [field]: field === 'key' ? nextVal.toUpperCase().replace(/[^A-Z0-9_]/g, '') : nextVal,
            }
          : row
      )
    );
    setEnvDirty(true);
  }

  function removeEnvRow(id: string) {
    if (isSuspended) return;
    setEnvRows((prev) => prev.filter((row) => row.id !== id));
    setEnvDirty(true);
  }

  async function saveDotEnv() {
    if (isSuspended) return;
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k) continue;
      if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) {
        void showErrorToast(
          'Nama Variabel Tidak Valid',
          `Key "${k}" harus berupa huruf kapital, angka, atau underscore.`
        );
        return;
      }
      if (RESERVED_ENV_KEYS.has(k)) {
        void showErrorToast('Key Dilarang', `Variabel "${k}" dilindungi oleh sistem.`);
        return;
      }
    }

    setEnvSaving(true);
    try {
      const serialized = serializeEnvRows(envRows);
      await apiFetch(`/api/servers/${server.id}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'write',
          path: '.env',
          content: serialized,
          encoding: 'utf8',
        }),
      });
      setEnvRows(parseEnvFileText(serialized));
      setEnvDirty(false);
      void showSuccessToast('File .env disimpan', 'Restart server agar perubahan diterapkan.');
    } catch (err) {
      void showErrorToast(
        'Gagal Menyimpan .env',
        err instanceof Error ? err.message : 'Gagal menulis file .env.'
      );
    } finally {
      setEnvSaving(false);
    }
  }

  function handleExportConfig() {
    const payload = {
      name: server.name,
      description: server.description,
      runtime: server.runtime,
      startupCommand: server.startupCommand,
      port: server.port,
      memoryLimitMb: server.memoryLimitMb,
      cpuLimitPercent: server.cpuLimitPercent,
      autoRestart: server.autoRestart,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = server.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    link.href = url;
    link.download = `${safeName || server.id}-config.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    void showSuccessToast('Konfigurasi diekspor', `${safeName || server.id}-config.json`);
  }

  async function handleDelete() {
    const confirmed = await showConfirmDialog({
      title: `Hapus server "${server.name}"?`,
      text: 'Tindakan ini permanen dan akan menghapus seluruh file server serta menghentikan proses yang berjalan.',
      confirmText: 'Ya, Hapus Server',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setDeleting(true);
    try {
      await apiFetch(`/api/servers/${server.id}`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'delete' }),
      });
      onDeleted(server.id);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Server',
        err instanceof Error ? err.message : 'Gagal menghapus server.'
      );
      setDeleting(false);
    }
  }

  async function handleToggleSuspend(nextSuspend: boolean) {
    if (!isAdmin) return;
    setSuspendBusy(true);
    try {
      const res = await apiFetch<{ server: ServerWithMetrics }>(`/api/servers/${server.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({
          action: nextSuspend ? 'suspend' : 'unsuspend',
          ...(nextSuspend && suspendReasonInput.trim()
            ? { reason: suspendReasonInput.trim() }
            : {}),
        }),
      });
      setSuspendReasonInput('');
      onUpdatedRef.current(res.server);
      void showSuccessToast(
        nextSuspend ? 'Server disuspend' : 'Suspend server dicabut',
        res.server.name
      );
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Status Suspend',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat mengubah status suspend.'
      );
    } finally {
      setSuspendBusy(false);
    }
  }

  const presets = STARTUP_PRESETS[server.runtime] || [];

  return (
    <div className="space-y-6 max-w-3xl pb-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
            Pengaturan Server
          </h2>
          <span className="text-[11px] font-mono text-zinc-500" role="status">
            {saveStatus === 'saving'
              ? 'Menyimpan...'
              : saveStatus === 'saved' && !saveError
              ? 'Tersimpan otomatis'
              : ''}
          </span>
        </div>

        <button
          type="button"
          onClick={handleExportConfig}
          className="h-8 px-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Ekspor Config JSON</span>
        </button>
      </div>

      {isSuspended && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
          <Ban className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
          <div className="min-w-0">
            <div className="font-semibold">Pengaturan Server Dikunci (Disuspend)</div>
            <div className="text-[11px] mt-0.5 text-red-600/90 dark:text-red-300/90">
              {server.suspendedReason || 'Server ini sedang disuspend oleh administrator.'} Perubahan startup, resource, dan .env tidak dapat dilakukan hingga suspend dicabut.
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
        {/* Runtime & Container Isolation Info */}
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-zinc-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                Informasi Runtime &amp; Isolasi
              </h3>
            </div>
            <span className="text-[11px] font-mono text-zinc-500">
              {server.runtime === 'nodejs' ? 'Node.js Runtime' : 'Python Runtime'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="px-3 py-2 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-[11px] text-zinc-500">Server UUID / ID</div>
                <div className="font-mono text-zinc-900 dark:text-zinc-100 truncate">
                  {server.id}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(server.id);
                    setCopiedId(true);
                    void showSuccessToast('ID Server disalin', server.id);
                    setTimeout(() => setCopiedId(false), 1600);
                  }
                }}
                aria-label="Salin Server ID"
                className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center text-zinc-500 cursor-pointer shrink-0"
              >
                {copiedId ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="px-3 py-2 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 min-w-0">
              <div className="text-[11px] text-zinc-500">Endpoint &amp; Direktori Kerja</div>
              <div className="font-mono text-zinc-900 dark:text-zinc-100 truncate tabular-nums">
                0.0.0.0:{server.port} · /home/container
              </div>
            </div>

            <div className="px-3 py-2 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 min-w-0">
              <div className="text-[11px] text-zinc-500">Kepemilikan &amp; Akses</div>
              <div className="text-zinc-900 dark:text-zinc-100 truncate">
                {server.ownerName ? `${server.ownerName} · ` : ''}
                <span className="font-mono text-[11px] text-zinc-500">
                  {server.accessRole === 'subuser'
                    ? 'Kolaborator'
                    : server.accessRole === 'admin'
                    ? 'Admin'
                    : 'Pemilik Utama'}
                </span>
              </div>
            </div>

            <div className="px-3 py-2 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 min-w-0">
              <div className="text-[11px] text-zinc-500">Dibuat Pada</div>
              <div className="font-mono text-zinc-900 dark:text-zinc-100 truncate tabular-nums">
                {new Date(server.createdAt).toLocaleString('id-ID', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-zinc-200/80 dark:border-zinc-800/80 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
              <Network className="w-3.5 h-3.5 text-cyan-500" />
              <span>Alokasi Jaringan &amp; Koneksi Internal</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
              <div className="px-2.5 py-1.5 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 truncate tabular-nums">
                Bind Host: <span className="text-zinc-900 dark:text-zinc-100">0.0.0.0:{server.port}</span>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 truncate tabular-nums">
                Loopback: <span className="text-zinc-900 dark:text-zinc-100">127.0.0.1:{server.port}</span>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 truncate tabular-nums">
                Env Suntik: <span className="text-zinc-900 dark:text-zinc-100">PORT={server.port}</span>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-white dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
                Direktori DB: <span className="text-zinc-900 dark:text-zinc-100">.cmnty_db/</span>
              </div>
            </div>
          </div>
        </div>

        {/* Startup Command */}
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <Terminal className="w-4 h-4 text-zinc-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
              Startup Command
            </h3>
          </div>

          <div className="space-y-2">
            <label htmlFor="startup-input" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Perintah Startup
            </label>
            <input
              id="startup-input"
              type="text"
              required
              disabled={isSuspended}
              value={startupCommand}
              onChange={(e) => {
                setStartupCommand(e.target.value);
                if (saveError) setSaveError(null);
              }}
              placeholder={server.runtime === 'nodejs' ? 'node index.js' : 'python3 -u main.py'}
              className="w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
            />
            {presets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-zinc-500 mr-0.5">Preset:</span>
                {presets.map((preset) => (
                  <button
                    key={preset.command}
                    type="button"
                    disabled={isSuspended}
                    onClick={() => {
                      setStartupCommand(preset.command);
                      if (saveError) setSaveError(null);
                    }}
                    className={`h-6 px-2 rounded border text-[11px] font-mono transition-colors cursor-pointer disabled:opacity-50 ${
                      startupCommand.trim() === preset.command
                        ? 'border-cyan-500/50 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                        : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-600'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
            {saveError && (
              <p className="text-[11px] text-red-500" role="status">
                {saveError}
              </p>
            )}
          </div>

          <label className="flex items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              disabled={isSuspended}
              checked={autoRestart}
              onChange={(e) => setAutoRestart(e.target.checked)}
              className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 accent-zinc-900 dark:accent-zinc-100 shrink-0 disabled:opacity-50"
            />
            <span>Auto-restart otomatis saat proses berhenti</span>
          </label>
        </div>

        {/* Resource Allocation */}
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-zinc-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                Alokasi Resource
              </h3>
            </div>
            {hostInfo && (
              <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                Tersedia host: {hostInfo.availableMemoryMb} MB RAM · {hostInfo.availableCpuPercent}% CPU
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-mem-limit" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Batas Memori RAM
              </label>
              <select
                id="srv-mem-limit"
                disabled={isSuspended}
                value={memoryLimitMb}
                onChange={(e) => {
                  setMemoryLimitMb(Number(e.target.value));
                  if (saveError) setSaveError(null);
                }}
                className="w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
              >
                {memoryOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-cpu-limit" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Batas CPU
              </label>
              <select
                id="srv-cpu-limit"
                disabled={isSuspended}
                value={cpuLimitPercent}
                onChange={(e) => {
                  setCpuLimitPercent(Number(e.target.value));
                  if (saveError) setSaveError(null);
                }}
                className="w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
              >
                {cpuOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Detail Server */}
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
              Detail Server
            </h3>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                Nama Server
              </label>
              <input
                id="srv-name"
                type="text"
                required
                disabled={isSuspended}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (saveError) setSaveError(null);
                }}
                className="w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-desc" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                Catatan
              </label>
              <input
                id="srv-desc"
                type="text"
                disabled={isSuspended}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (saveError) setSaveError(null);
                }}
                placeholder="Deskripsi singkat"
                className="w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5 col-span-2">
              <label htmlFor="srv-port-edit" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Port Internal
              </label>
              <input
                id="srv-port-edit"
                type="number"
                min={1024}
                max={65535}
                value={isAdmin ? portInput : String(server.port)}
                readOnly={!isAdmin || isSuspended}
                disabled={isSuspended}
                aria-readonly={!isAdmin || isSuspended}
                onChange={(e) => {
                  if (isAdmin && !isSuspended) setPortInput(e.target.value);
                }}
                className={
                  isAdmin && !isSuspended
                    ? 'w-full h-9 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500'
                    : 'w-full h-9 px-3 rounded bg-zinc-100 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 text-xs font-mono text-zinc-500 dark:text-zinc-400 cursor-default focus:outline-none'
                }
              />
              {isAdmin && portError && (
                <p className="text-[11px] text-red-500">{portError}</p>
              )}
            </div>
          </div>
        </div>

        {/* Visual .env Manager */}
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-zinc-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                Environment Variables (.env)
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRevealEnvValues((v) => !v)}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
              >
                {revealEnvValues ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{revealEnvValues ? 'Sembunyikan' : 'Tampilkan'}</span>
              </button>
              <button
                type="button"
                disabled={isSuspended}
                onClick={addEnvRow}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-3 h-3" />
                <span>Tambah</span>
              </button>
            </div>
          </div>

          {envLoading ? (
            <div className="text-xs text-zinc-500 py-2">Memuat variabel .env...</div>
          ) : envRows.length === 0 ? (
            <div className="text-xs text-zinc-500 py-2">
              Belum ada variabel di file <code className="font-mono">.env</code>. Klik &quot;Tambah&quot; untuk menambahkan environment variable.
            </div>
          ) : (
            <div className="space-y-2">
              {envRows.map((row) => (
                <div key={row.id} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    disabled={isSuspended}
                    aria-label="Nama variabel env"
                    value={row.key}
                    onChange={(e) => updateEnvRow(row.id, 'key', e.target.value)}
                    placeholder="NAMA_KEY"
                    className="col-span-5 h-8 px-2.5 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
                  />
                  <input
                    type={revealEnvValues ? 'text' : 'password'}
                    disabled={isSuspended}
                    aria-label="Nilai variabel env"
                    value={row.value}
                    onChange={(e) => updateEnvRow(row.id, 'value', e.target.value)}
                    placeholder="nilai"
                    className="col-span-6 h-8 px-2.5 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
                  />
                  <div className="col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={isSuspended}
                      onClick={() => removeEnvRow(row.id)}
                      aria-label={`Hapus variabel ${row.key || 'env'}`}
                      className="w-8 h-8 rounded border border-zinc-200 dark:border-zinc-800 hover:border-red-500/40 hover:bg-red-500/10 text-zinc-400 hover:text-red-500 flex items-center justify-center cursor-pointer transition-colors disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/80 dark:border-zinc-800/80">
            <span className="text-[11px] text-zinc-500">
              Variabel <code className="font-mono">PORT={server.port}</code> disuntikkan otomatis saat server berjalan.
            </span>
            <button
              type="button"
              disabled={isSuspended || envSaving || !envDirty}
              onClick={saveDotEnv}
              className="h-8 px-3.5 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-40 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{envSaving ? 'Menyimpan...' : 'Simpan .env'}</span>
            </button>
          </div>
        </div>
      </div>

      {isAdmin && (
        <div className="bg-amber-500/5 border border-amber-500/25 rounded-lg p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-amber-500/20">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-500" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                Admin Governance
              </h3>
            </div>
            <Link
              href="/admin/server"
              className="text-[11px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline"
            >
              Kelola Transfer Pemilik di Admin →
            </Link>
          </div>

          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            {isSuspended
              ? 'Server ini sedang dalam status SUSPEND. Mencabut suspend akan mengembalikan akses start/restart, file, database, dan backup kepada pemilik.'
              : 'Men-suspend server akan langsung menghentikan proses yang berjalan dan mengunci seluruh operasi mutasi maupun eksekusi.'}
          </p>

          {isSuspended ? (
            <button
              type="button"
              disabled={suspendBusy}
              onClick={() => void handleToggleSuspend(false)}
              className="h-8 px-3.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{suspendBusy ? 'Memproses...' : 'Cabut Suspend Server'}</span>
            </button>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                type="text"
                value={suspendReasonInput}
                onChange={(e) => setSuspendReasonInput(e.target.value)}
                placeholder="Alasan suspend (opsional, misal: Pemakaian CPU berlebih)"
                maxLength={200}
                className="flex-1 h-8 px-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-500"
              />
              <button
                type="button"
                disabled={suspendBusy}
                onClick={() => void handleToggleSuspend(true)}
                className="h-8 px-3.5 rounded border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>{suspendBusy ? 'Memproses...' : 'Suspend Server'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {canDelete ? (
        <div className="bg-red-500/5 border border-red-500/20 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-red-500/20">
            <ShieldAlert className="w-4 h-4 text-red-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
              Hapus Server
            </h3>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            Tindakan ini permanen dan akan menghapus seluruh file server serta menghentikan proses yang berjalan.
          </p>

          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            className="h-8 px-3.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{deleting ? 'Menghapus...' : 'Hapus Server Ini'}</span>
          </button>
        </div>
      ) : (
        <div className="bg-zinc-50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 flex items-center gap-2.5 text-xs text-zinc-500">
          <Lock className="w-4 h-4 shrink-0 text-zinc-400" />
          <span>Hanya pemilik utama server atau administrator yang dapat menghapus instance ini.</span>
        </div>
      )}
    </div>
  );
}
