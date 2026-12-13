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
import { ZhIconCrown, ZhIconServer } from './zhaher-icons';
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

  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [envLoading, setEnvLoading] = useState(true);
  const [envSaving, setEnvSaving] = useState(false);
  const [envDirty, setEnvDirty] = useState(false);
  const envDirtyRef = useRef(false);
  const [revealEnvValues, setRevealEnvValues] = useState(false);
  const envIdCounterRef = useRef(0);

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
    <div className="space-y-5 max-w-4xl pb-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-[17px] font-bold tracking-tight text-[var(--text)]">
            Pengaturan Server
          </h2>
          {saveStatus === 'saving' ? (
            <span className="zh-tag" role="status">
              Menyimpan...
            </span>
          ) : saveStatus === 'saved' && !saveError ? (
            <span className="zh-tag acc" role="status">
              Tersimpan otomatis
            </span>
          ) : null}
        </div>

        <button type="button" onClick={handleExportConfig} className="zh-btn sec sm">
          <Download className="w-3.5 h-3.5" />
          <span>Ekspor Config JSON</span>
        </button>
      </div>

      {isSuspended && (
        <div className="zh-warn">
          <span className="zh-qi !w-9 !h-9 bg-[var(--red)] text-white shrink-0">
            <Ban className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <div className="font-bold text-[13px]">Pengaturan Server Dikunci (Disuspend)</div>
            <div className="text-xs mt-0.5">
              {server.suspendedReason || 'Server ini sedang disuspend oleh administrator.'} Perubahan startup, resource, dan .env tidak dapat dilakukan hingga suspend dicabut.
            </div>
          </div>
        </div>
      )}

      <div className="space-y-5">
        {/* Runtime & Container Isolation Info */}
        <div className="zh-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <div className="flex items-center gap-2.5">
              <span className="zh-qi !w-9 !h-9 bg-[var(--sky)] text-[#0b2438]">
                <ZhIconServer className="w-4 h-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[var(--text)]">
                Informasi Runtime &amp; Isolasi
              </h3>
            </div>
            <span className={server.runtime === 'nodejs' ? 'zh-tag acc' : 'zh-tag sky'}>
              {server.runtime === 'nodejs' ? 'Node.js Runtime' : 'Python Runtime'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="zh-card-sm px-3.5 py-2.5 bg-[var(--card2)] flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-[var(--dim)]">Server UUID / ID</div>
                <div className="font-mono font-bold text-[var(--text)] truncate">{server.id}</div>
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
                className="zh-ib !w-8 !h-8 !rounded-[10px]"
              >
                {copiedId ? (
                  <Check className="w-3.5 h-3.5 text-[var(--ok)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="zh-card-sm px-3.5 py-2.5 bg-[var(--card2)] min-w-0">
              <div className="text-[11px] font-bold text-[var(--dim)]">Endpoint &amp; Direktori Kerja</div>
              <div className="font-mono font-bold text-[var(--text)] truncate tabular-nums">
                0.0.0.0:{server.port} · /home/container
              </div>
            </div>

            <div className="zh-card-sm px-3.5 py-2.5 bg-[var(--card2)] min-w-0">
              <div className="text-[11px] font-bold text-[var(--dim)]">Kepemilikan &amp; Akses</div>
              <div className="font-bold text-[var(--text)] truncate">
                {server.ownerName ? `${server.ownerName} · ` : ''}
                <span className="font-mono text-[11px] text-[var(--dim)]">
                  {server.accessRole === 'admin' ? 'Admin' : 'Pemilik Utama'}
                </span>
              </div>
            </div>

            <div className="zh-card-sm px-3.5 py-2.5 bg-[var(--card2)] min-w-0">
              <div className="text-[11px] font-bold text-[var(--dim)]">Dibuat Pada</div>
              <div className="font-mono font-bold text-[var(--text)] truncate tabular-nums">
                {new Date(server.createdAt).toLocaleString('id-ID', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </div>
            </div>
          </div>

          <div className="pt-2 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.14)] space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text)]">
              <Network className="w-3.5 h-3.5 text-[var(--blue)]" />
              <span>Alokasi Jaringan &amp; Isolasi Container</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px] font-mono text-[var(--dim)]">
              <div className="px-3 py-2 rounded-[11px] bg-[var(--card2)] border-[2px] border-[var(--ink)] truncate tabular-nums">
                Bind Host: <span className="font-bold text-[var(--text)]">0.0.0.0:{server.port}</span>
              </div>
              <div className="px-3 py-2 rounded-[11px] bg-[var(--card2)] border-[2px] border-[var(--ink)] truncate tabular-nums">
                Loopback: <span className="font-bold text-[var(--text)]">127.0.0.1:{server.port}</span>
              </div>
              <div className="px-3 py-2 rounded-[11px] bg-[var(--card2)] border-[2px] border-[var(--ink)] truncate tabular-nums">
                Env Suntik: <span className="font-bold text-[var(--text)]">PORT={server.port}</span>
              </div>
              <div className="px-3 py-2 rounded-[11px] bg-[var(--card2)] border-[2px] border-[var(--ink)] truncate">
                Workspace: <span className="font-bold text-[var(--text)]">Terisolasi per instance</span>
              </div>
            </div>
          </div>
        </div>

        {/* Startup Command */}
        <div className="zh-card p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2.5 pb-3 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <span className="zh-qi !w-9 !h-9 bg-[rgb(var(--acc))] text-[var(--me-t)]">
              <Terminal className="w-4 h-4" />
            </span>
            <h3 className="text-[14px] font-bold text-[var(--text)]">Startup Command</h3>
          </div>

          <div className="space-y-2">
            <label htmlFor="startup-input" className="block text-xs font-bold text-[var(--text)]">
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
              className="zh-inp font-mono text-xs disabled:opacity-50"
            />
            {presets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] font-bold text-[var(--dim)] mr-0.5">Preset:</span>
                {presets.map((preset) => (
                  <button
                    key={preset.command}
                    type="button"
                    disabled={isSuspended}
                    onClick={() => {
                      setStartupCommand(preset.command);
                      if (saveError) setSaveError(null);
                    }}
                    className={`zh-chip !h-7 !px-2.5 !text-[11px] font-mono ${
                      startupCommand.trim() === preset.command ? 'on' : ''
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
            {saveError && (
              <p className="text-xs font-bold text-[var(--red)]" role="status">
                {saveError}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 pt-2 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.14)]">
            <span className="text-xs font-bold text-[var(--text)]">
              Auto-restart otomatis saat proses berhenti
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={autoRestart}
              aria-label="Auto-restart otomatis saat proses berhenti"
              disabled={isSuspended}
              onClick={() => setAutoRestart((v) => !v)}
              className={`zh-sw ${autoRestart ? 'on' : ''} disabled:opacity-50`}
            />
          </div>
        </div>

        {/* Resource Allocation */}
        <div className="zh-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <div className="flex items-center gap-2.5">
              <span className="zh-qi !w-9 !h-9 bg-[var(--yellow)] text-[#241a00]">
                <Cpu className="w-4 h-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[var(--text)]">Alokasi Resource</h3>
            </div>
            {hostInfo && (
              <span className="zh-tag card2 font-mono tabular-nums">
                Tersedia: {hostInfo.availableMemoryMb} MB · {hostInfo.availableCpuPercent}% CPU
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-mem-limit" className="block text-xs font-bold text-[var(--text)]">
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
                className="zh-inp font-mono text-xs disabled:opacity-50"
              >
                {memoryOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-cpu-limit" className="block text-xs font-bold text-[var(--text)]">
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
                className="zh-inp font-mono text-xs disabled:opacity-50"
              >
                {cpuOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <p className="text-[11px] text-[var(--dim)] font-mono">
            Batas maksimal per server: 1 GB (1024 MB) RAM · 35% CPU.
          </p>
        </div>

        {/* Detail Server */}
        <div className="zh-card p-4 sm:p-5 space-y-4">
          <div className="pb-3 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <h3 className="text-[14px] font-bold text-[var(--text)]">Detail Server</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-name" className="block text-xs font-bold text-[var(--text)] truncate">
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
                className="zh-inp text-xs disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5 min-w-0">
              <label htmlFor="srv-desc" className="block text-xs font-bold text-[var(--text)] truncate">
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
                className="zh-inp text-xs disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="srv-port-edit" className="block text-xs font-bold text-[var(--text)]">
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
                className={`zh-inp font-mono text-xs ${
                  !isAdmin || isSuspended ? 'opacity-65 cursor-default' : ''
                }`}
              />
              {isAdmin && portError && (
                <p className="text-xs font-bold text-[var(--red)]">{portError}</p>
              )}
            </div>
          </div>
        </div>

        {/* Visual .env Manager */}
        <div className="zh-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <div className="flex items-center gap-2.5">
              <span className="zh-qi !w-9 !h-9 bg-[var(--pink)] text-[#360c20]">
                <KeyRound className="w-4 h-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[var(--text)]">
                Environment Variables (.env)
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRevealEnvValues((v) => !v)}
                className="zh-btn sec xs"
              >
                {revealEnvValues ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{revealEnvValues ? 'Sembunyikan' : 'Tampilkan'}</span>
              </button>
              <button
                type="button"
                disabled={isSuspended}
                onClick={addEnvRow}
                className="zh-btn xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah</span>
              </button>
            </div>
          </div>

          {envLoading ? (
            <div className="text-xs text-[var(--dim)] py-2">Memuat variabel .env...</div>
          ) : envRows.length === 0 ? (
            <div className="text-xs text-[var(--dim)] py-2">
              Belum ada variabel di file <code className="font-mono font-bold">.env</code>. Klik &quot;Tambah&quot; untuk menambahkan environment variable.
            </div>
          ) : (
            <div className="space-y-2.5">
              {envRows.map((row) => (
                <div key={row.id} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    disabled={isSuspended}
                    aria-label="Nama variabel env"
                    value={row.key}
                    onChange={(e) => updateEnvRow(row.id, 'key', e.target.value)}
                    placeholder="NAMA_KEY"
                    className="col-span-5 zh-inp !min-h-[38px] font-mono text-xs disabled:opacity-50"
                  />
                  <input
                    type={revealEnvValues ? 'text' : 'password'}
                    disabled={isSuspended}
                    aria-label="Nilai variabel env"
                    value={row.value}
                    onChange={(e) => updateEnvRow(row.id, 'value', e.target.value)}
                    placeholder="nilai"
                    className="col-span-6 zh-inp !min-h-[38px] font-mono text-xs disabled:opacity-50"
                  />
                  <div className="col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={isSuspended}
                      onClick={() => removeEnvRow(row.id)}
                      aria-label={`Hapus variabel ${row.key || 'env'}`}
                      className="zh-ib !w-9 !h-9 text-[var(--red)] hover:bg-[var(--red)] hover:text-white disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.14)]">
            <span className="text-xs text-[var(--dim)]">
              Variabel <code className="font-mono font-bold">PORT={server.port}</code> disuntikkan otomatis saat server berjalan.
            </span>
            <button
              type="button"
              disabled={isSuspended || envSaving || !envDirty}
              onClick={saveDotEnv}
              className="zh-btn sm"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{envSaving ? 'Menyimpan...' : 'Simpan .env'}</span>
            </button>
          </div>
        </div>
      </div>

      {isAdmin && (
        <div className="zh-ow-hero space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b-[2px] border-[#241a00]/20">
            <div className="flex items-center gap-2.5">
              <span className="zh-ow-crown !w-10 !h-10">
                <ZhIconCrown className="w-5 h-5" />
              </span>
              <h3 className="text-[14px] font-bold">Admin Governance</h3>
            </div>
            <Link href="/admin/server" className="zh-btn sec xs">
              Kelola Transfer Pemilik di Admin →
            </Link>
          </div>

          <p className="text-xs font-semibold">
            {isSuspended
              ? 'Server ini sedang dalam status SUSPEND. Mencabut suspend akan mengembalikan akses start/restart, file, dan jadwal kepada pemilik.'
              : 'Men-suspend server akan langsung menghentikan proses yang berjalan dan mengunci seluruh operasi mutasi maupun eksekusi.'}
          </p>

          {isSuspended ? (
            <button
              type="button"
              disabled={suspendBusy}
              onClick={() => void handleToggleSuspend(false)}
              className="zh-btn sm"
            >
              <ShieldCheck className="w-4 h-4" />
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
                className="zh-inp flex-1 !min-h-[40px] text-xs"
              />
              <button
                type="button"
                disabled={suspendBusy}
                onClick={() => void handleToggleSuspend(true)}
                className="zh-btn red sm"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>{suspendBusy ? 'Memproses...' : 'Suspend Server'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {canDelete ? (
        <div className="zh-card p-4 sm:p-5 space-y-3.5 border-[var(--red)]">
          <div className="flex items-center gap-2.5 pb-2.5 border-b-[2px] border-[rgb(var(--wpc)/0.14)]">
            <span className="zh-qi !w-9 !h-9 bg-[var(--red)] text-white">
              <ShieldAlert className="w-4 h-4" />
            </span>
            <h3 className="text-[14px] font-bold text-[var(--red)]">Hapus Server</h3>
          </div>
          <p className="text-xs text-[var(--dim)]">
            Tindakan ini permanen dan akan menghapus seluruh file server serta menghentikan proses yang berjalan.
          </p>

          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            className="zh-btn red sm"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{deleting ? 'Menghapus...' : 'Hapus Server Ini'}</span>
          </button>
        </div>
      ) : (
        <div className="zh-card p-4 flex items-center gap-2.5 text-xs text-[var(--dim)]">
          <Lock className="w-4 h-4 shrink-0" />
          <span>Hanya pemilik utama server atau administrator yang dapat menghapus instance ini.</span>
        </div>
      )}
    </div>
  );
}
