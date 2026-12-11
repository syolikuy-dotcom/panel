'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import { motion } from 'motion/react';
import {
  Archive,
  Check,
  Copy,
  Download,
  HardDrive,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react';
import { apiFetch, buildAuthHeaders } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type { ServerBackup } from '@/lib/types';

interface ServerBackupsTabProps {
  serverId: string;
  serverName: string;
  canWriteFiles?: boolean;
  isSuspended?: boolean;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelative(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
  } catch {
    return '—';
  }
}

export default function ServerBackupsTab({
  serverId,
  serverName,
  canWriteFiles = true,
  isSuspended = false,
}: ServerBackupsTabProps) {
  const { domainVersions } = usePanel();
  const backupsVersion = domainVersions[`server:${serverId}:backups`] || 0;
  const [backups, setBackups] = useState<ServerBackup[]>([]);
  const [maxBackups, setMaxBackups] = useState(10);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [backupName, setBackupName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedHashId, setCopiedHashId] = useState<string | null>(null);

  const fetchBackups = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{ backups: ServerBackup[]; maxBackups?: number }>(
          `/api/servers/${encodeURIComponent(serverId)}/backups`
        );
        setBackups(res.backups || []);
        if (typeof res.maxBackups === 'number') setMaxBackups(res.maxBackups);
      } catch (err) {
        if (!silent) {
          void showErrorToast(
            'Gagal Memuat Backup',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar snapshot backup.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [serverId]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ backups: ServerBackup[]; maxBackups?: number }>(
          `/api/servers/${encodeURIComponent(serverId)}/backups`
        );
        if (active) {
          setBackups(res.backups || []);
          if (typeof res.maxBackups === 'number') setMaxBackups(res.maxBackups);
        }
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Backup',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar snapshot backup.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [serverId]);

  useEffect(() => {
    if (backupsVersion <= 0) return;
    const timer = setTimeout(() => {
      void fetchBackups(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [backupsVersion, fetchBackups]);

  const summary = useMemo(() => {
    const totalBytes = backups.reduce((acc, b) => acc + (b.sizeBytes || 0), 0);
    const lockedCount = backups.filter((b) => b.locked).length;
    return {
      count: backups.length,
      totalBytes,
      lockedCount,
      latest: backups[0] || null,
    };
  }, [backups]);

  async function handleCreateBackup(e: React.FormEvent) {
    e.preventDefault();
    if (backups.length >= maxBackups) {
      await showErrorAlert(
        'Batas Backup Tercapai',
        `Maksimal ${maxBackups} snapshot backup per server. Hapus backup lama yang tidak terkunci terlebih dahulu.`
      );
      return;
    }

    setCreating(true);
    try {
      const res = await apiFetch<{ backup: ServerBackup }>(
        `/api/servers/${encodeURIComponent(serverId)}/backups`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'create',
            ...(backupName.trim() ? { name: backupName.trim() } : {}),
          }),
        }
      );
      setBackups((prev) => [res.backup, ...prev]);
      setBackupName('');
      void showSuccessToast(
        'Snapshot backup dibuat',
        `${res.backup.name} (${res.backup.fileCount} file)`
      );
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Backup',
        err instanceof Error ? err.message : 'Gagal membuat snapshot backup.'
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleLock(backup: ServerBackup) {
    setBusyId(backup.id);
    try {
      const res = await apiFetch<{ backup: ServerBackup }>(
        `/api/servers/${encodeURIComponent(serverId)}/backups`,
        {
          method: 'POST',
          body: wrapTransportBody({ action: 'toggle-lock', backupId: backup.id }),
        }
      );
      setBackups((prev) => prev.map((b) => (b.id === backup.id ? res.backup : b)));
      void showSuccessToast(
        res.backup.locked ? 'Backup dikunci' : 'Kunci backup dibuka',
        res.backup.name
      );
    } catch (err) {
      void showErrorToast(
        'Gagal Mengubah Kunci',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDownload(backup: ServerBackup) {
    setBusyId(backup.id);
    try {
      const res = await fetch(
        `/api/servers/${encodeURIComponent(serverId)}/backups?mode=download&backupId=${encodeURIComponent(
          backup.id
        )}`,
        {
          headers: buildAuthHeaders(),
          credentials: 'include',
        }
      );
      if (!res.ok) {
        let msg = `Gagal mengunduh (${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = backup.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void showSuccessToast('Arsip backup diunduh', backup.filename);
    } catch (err) {
      void showErrorToast(
        'Gagal Mengunduh Backup',
        err instanceof Error ? err.message : 'Gagal mengunduh file backup.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleRestore(backup: ServerBackup) {
    const confirmed = await showConfirmDialog({
      title: `Pulihkan "${backup.name}"?`,
      text: `Server "${serverName}" akan dihentikan sementara, seluruh file workspace (kecuali dependensi node_modules/.venv) akan diganti dengan isi arsip backup ini. Proses tidak dapat dibatalkan.`,
      confirmText: 'Ya, Pulihkan Workspace',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyId(backup.id);
    try {
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/backups`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'restore', backupId: backup.id }),
      });
      void showSuccessToast('Workspace berhasil dipulihkan', backup.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Memulihkan Backup',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat restore backup.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(backup: ServerBackup) {
    if (backup.locked) {
      await showErrorAlert(
        'Backup Terkunci',
        'Buka kunci backup ini terlebih dahulu sebelum menghapusnya.'
      );
      return;
    }

    const confirmed = await showConfirmDialog({
      title: `Hapus backup "${backup.name}"?`,
      text: 'Arsip ZIP dan metadata checksum akan dihapus permanen dari penyimpanan.',
      confirmText: 'Ya, Hapus Backup',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyId(backup.id);
    try {
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/backups`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'delete', backupId: backup.id }),
      });
      setBackups((prev) => prev.filter((b) => b.id !== backup.id));
      void showSuccessToast('Backup dihapus', backup.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Backup',
        err instanceof Error ? err.message : 'Gagal menghapus backup.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleCopyChecksum(backup: ServerBackup) {
    try {
      await navigator.clipboard.writeText(backup.sha256);
      setCopiedHashId(backup.id);
      setTimeout(() => setCopiedHashId((prev) => (prev === backup.id ? null : prev)), 1500);
      void showSuccessToast('SHA-256 disalin', backup.sha256.slice(0, 16) + '...');
    } catch {
    }
  }

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-12">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Kuota Snapshot
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            {summary.count} <span className="text-xs font-normal text-zinc-500">/ {maxBackups}</span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
            {maxBackups - summary.count} slot tersisa
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Total Ukuran Arsip
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            {formatBytes(summary.totalBytes)}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
            Kompresi ZIP workspace
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Snapshot Terkunci
          </div>
          <div className="text-lg font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-0.5">
            {summary.lockedCount}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
            Dilindungi dari penghapusan
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3 min-w-0">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Backup Terakhir
          </div>
          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-1 truncate">
            {summary.latest ? formatRelative(summary.latest.createdAt) : 'Belum ada'}
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate">
            {summary.latest ? `${summary.latest.fileCount} file` : 'Verifikasi SHA-256'}
          </div>
        </div>
      </div>

      {/* Create Backup Bar */}
      <form
        onSubmit={handleCreateBackup}
        className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex-1 min-w-0 space-y-1">
          <label
            htmlFor="new-backup-name"
            className="text-xs font-semibold text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5"
          >
            <Archive className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
            <span>Buat Snapshot Backup Baru</span>
          </label>
          <p className="text-[11px] text-zinc-500">
            Mengarsipkan seluruh file kode dan konfigurasi (dependensi <code className="font-mono">node_modules</code> / <code className="font-mono">.venv</code> dikecualikan agar ukuran ringkas).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
          <input
            id="new-backup-name"
            type="text"
            maxLength={64}
            disabled={isSuspended || !canWriteFiles}
            value={backupName}
            onChange={(e) => setBackupName(e.target.value)}
            placeholder="Label backup (opsional)"
            className="flex-1 sm:w-52 h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isSuspended || !canWriteFiles || creating || backups.length >= maxBackups}
            className="h-9 px-3.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            {creating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{creating ? 'Mengarsipkan...' : 'Buat Backup'}</span>
          </button>
        </div>
      </form>

      {/* Backups List */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
            <HardDrive className="w-3.5 h-3.5 text-zinc-400" />
            <span>Daftar Arsip Snapshot</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchBackups(false)}
            disabled={loading}
            className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Muat Ulang</span>
          </button>
        </div>

        {loading ? (
          <div className="p-4 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-2">
                <div className="space-y-1.5 flex-1">
                  <ShimmerBlock className="h-4 w-48" />
                  <ShimmerBlock className="h-3 w-72 max-w-full" />
                </div>
                <div className="flex items-center gap-1.5">
                  <ShimmerBlock className="h-8 w-20 rounded" />
                  <ShimmerBlock className="h-8 w-20 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : backups.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Belum ada snapshot backup
            </div>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              Buat backup sebelum melakukan perubahan besar atau pembaruan kode. Setiap snapshot dilengkapi verifikasi integritas SHA-256 dan proteksi restore zip-slip.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {backups.map((b, idx) => {
              const isBusy = busyId === b.id;
              return (
                <motion.div
                  key={b.id}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.14, delay: Math.min(idx * 0.03, 0.15) }}
                  className="p-3.5 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-zinc-50/70 dark:hover:bg-zinc-900/35 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {b.name}
                      </span>
                      {b.locked && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-amber-600 dark:text-amber-400">
                          <Lock className="w-3 h-3" />
                          <span>Terkunci</span>
                        </span>
                      )}
                      <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                        · {formatBytes(b.sizeBytes)} · {b.fileCount} file
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-zinc-500">
                      <span className="font-mono">{formatRelative(b.createdAt)}</span>
                      <span>·</span>
                      <span>Oleh {b.createdBy}</span>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyChecksum(b)}
                        title="Salin checksum SHA-256 penuh"
                        className="inline-flex items-center gap-1 font-mono text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        <ShieldCheck className="w-3 h-3 text-emerald-500 shrink-0" />
                        <span>sha256:{b.sha256.slice(0, 12)}</span>
                        {copiedHashId === b.id ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-2.5 h-2.5 opacity-60" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDownload(b)}
                      className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Unduh</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || !canWriteFiles || isBusy}
                      onClick={() => void handleRestore(b)}
                      className="h-8 px-2.5 rounded border border-cyan-500/35 bg-cyan-500/5 hover:bg-cyan-500/15 text-xs font-medium text-cyan-700 dark:text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Pulihkan</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => void handleToggleLock(b)}
                      title={b.locked ? 'Buka kunci backup' : 'Kunci agar tidak terhapus'}
                      className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      {b.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      <span className="hidden sm:inline">{b.locked ? 'Buka' : 'Kunci'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || !canWriteFiles || isBusy || b.locked}
                      onClick={() => void handleDelete(b)}
                      title={b.locked ? 'Buka kunci dahulu untuk menghapus' : 'Hapus backup'}
                      className="h-8 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-35 disabled:cursor-not-allowed text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Hapus</span>
                    </button>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
