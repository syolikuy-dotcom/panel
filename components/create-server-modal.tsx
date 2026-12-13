'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Box, Check, Code2, Cpu, MemoryStick, Terminal, X } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { showErrorAlert, showSuccessToast, showWarningAlert } from '@/lib/alerts';
import {
  getDefaultCpuPercent,
  getDefaultMemoryMb,
  getHostCpuOptions,
  getHostMemoryOptions,
} from '@/lib/resource-limits';
import { SERVER_BLUEPRINTS } from '@/lib/templates';
import { ZhIconAlert, ZhIconPlus } from './zhaher-icons';
import type {
  AdminUserSummary,
  HostInfo,
  ServerRuntime,
  ServerWithMetrics,
} from '@/lib/types';

interface CreateServerModalProps {
  open: boolean;
  hostInfo: HostInfo | null;
  isAdmin?: boolean;
  currentUserId?: string;
  users?: AdminUserSummary[];
  initialOwnerId?: string;
  onClose: () => void;
  onCreated: (server: ServerWithMetrics) => void;
}

export default function CreateServerModal({
  open,
  hostInfo,
  isAdmin = false,
  currentUserId = '',
  users,
  initialOwnerId,
  onClose,
  onCreated,
}: CreateServerModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<ServerRuntime>('nodejs');
  const [blueprintId, setBlueprintId] = useState<string>('node-http');
  const [startupCommand, setStartupCommand] = useState('node index.js');
  const [selectedMemoryMb, setSelectedMemoryMb] = useState<number | null>(null);
  const [selectedCpuPercent, setSelectedCpuPercent] = useState<number | null>(null);
  const [autoRestart, setAutoRestart] = useState(false);
  const ownerSelectionKey = `${open}:${initialOwnerId || ''}:${currentUserId}`;
  const [ownerSelection, setOwnerSelection] = useState<{ key: string; id: string } | null>(null);
  const selectedOwnerId =
    ownerSelection?.key === ownerSelectionKey
      ? ownerSelection.id
      : initialOwnerId || currentUserId;
  const [fetchedUsers, setFetchedUsers] = useState<AdminUserSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const ownerOptions = useMemo(() => {
    if (!isAdmin) return [];
    if (users && users.length > 0) return users;
    return fetchedUsers;
  }, [isAdmin, users, fetchedUsers]);

  const effectiveOwnerId = useMemo(() => {
    if (!isAdmin) return '';
    if (selectedOwnerId && ownerOptions.some((u) => u.id === selectedOwnerId)) {
      return selectedOwnerId;
    }
    if (initialOwnerId && ownerOptions.some((u) => u.id === initialOwnerId)) {
      return initialOwnerId;
    }
    if (currentUserId && ownerOptions.some((u) => u.id === currentUserId)) {
      return currentUserId;
    }
    return ownerOptions[0]?.id || currentUserId || '';
  }, [isAdmin, selectedOwnerId, initialOwnerId, currentUserId, ownerOptions]);

  const availableBlueprints = useMemo(
    () => SERVER_BLUEPRINTS.filter((bp) => bp.runtime === runtime),
    [runtime]
  );

  const selectedBlueprint = useMemo(
    () =>
      availableBlueprints.find((bp) => bp.id === blueprintId) ||
      availableBlueprints[0] ||
      null,
    [availableBlueprints, blueprintId]
  );

  const memoryOptions = useMemo(() => getHostMemoryOptions(hostInfo, 0), [hostInfo]);
  const cpuOptions = useMemo(() => getHostCpuOptions(hostInfo, 0), [hostInfo]);

  const defaultMemoryMb = getDefaultMemoryMb(hostInfo);
  const defaultCpuPercent = getDefaultCpuPercent(hostInfo);

  const memoryLimitMb =
    selectedMemoryMb !== null && memoryOptions.some((o) => o.value === selectedMemoryMb)
      ? selectedMemoryMb
      : defaultMemoryMb;
  const cpuLimitPercent =
    selectedCpuPercent !== null && cpuOptions.some((o) => o.value === selectedCpuPercent)
      ? selectedCpuPercent
      : defaultCpuPercent;

  const resourceUnavailable = memoryOptions.length === 0 || cpuOptions.length === 0;

  useEffect(() => {
    if (!open || !isAdmin || (users && users.length > 0)) return;
    let active = true;
    async function loadUsers() {
      try {
        const res = await apiFetch<{ users: AdminUserSummary[] }>('/api/admin/users');
        if (active) setFetchedUsers(res.users);
      } catch {
      }
    }
    void loadUsers();
    return () => {
      active = false;
    };
  }, [open, isAdmin, users]);

  useEffect(() => {
    if (open && hostInfo && resourceUnavailable) {
      void showWarningAlert(
        'Resource Host Penuh',
        'Sisa memori atau batas CPU host sudah habis digunakan oleh server aktif lainnya. Hentikan atau kurangi batas resource server lain terlebih dahulu.'
      );
    }
  }, [open, hostInfo, resourceUnavailable]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  function handleRuntimeChange(nextRuntime: ServerRuntime) {
    setRuntime(nextRuntime);
    const defaultBp =
      SERVER_BLUEPRINTS.find((bp) => bp.runtime === nextRuntime && !bp.id.startsWith('blank')) ||
      SERVER_BLUEPRINTS.find((bp) => bp.runtime === nextRuntime);
    if (defaultBp) {
      setBlueprintId(defaultBp.id);
      setStartupCommand(defaultBp.startupCommand);
    } else {
      setStartupCommand(nextRuntime === 'nodejs' ? 'node index.js' : 'python3 -u main.py');
    }
  }

  function handleBlueprintSelect(bpId: string) {
    setBlueprintId(bpId);
    const bp = SERVER_BLUEPRINTS.find((item) => item.id === bpId);
    if (bp) {
      setStartupCommand(bp.startupCommand);
    }
  }

  function handleCloseModal() {
    if (submitting) return;
    setOwnerSelection(null);
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (resourceUnavailable) {
      await showWarningAlert(
        'Resource Host Penuh',
        'Sisa memori atau batas CPU host sudah habis digunakan.'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ server: ServerWithMetrics }>(
        '/api/servers',
        {
          method: 'POST',
          body: wrapTransportBody({
            ...(isAdmin && effectiveOwnerId ? { ownerId: effectiveOwnerId } : {}),
            name,
            description,
            runtime,
            startupCommand,
            memoryLimitMb,
            cpuLimitPercent,
            autoRestart,
          }),
        }
      );

      if (selectedBlueprint && selectedBlueprint.files.length > 0) {
        for (const file of selectedBlueprint.files) {
          await apiFetch(`/api/servers/${encodeURIComponent(res.server.id)}/files`, {
            method: 'POST',
            body: wrapTransportBody({
              action: 'write',
              path: file.path,
              content: file.content,
              encoding: 'utf8',
            }),
          });
        }
      }

      setName('');
      setDescription('');
      setRuntime('nodejs');
      setBlueprintId('node-http');
      setStartupCommand('node index.js');
      setSelectedMemoryMb(null);
      setSelectedCpuPercent(null);
      setAutoRestart(false);
      setOwnerSelection(null);
      void showSuccessToast(
        'Server berhasil dibuat',
        selectedBlueprint && selectedBlueprint.files.length > 0
          ? `${res.server.name} (${selectedBlueprint.name}) siap dijalankan`
          : `${res.server.name} siap digunakan`
      );
      onCreated(res.server);
      onClose();
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Server',
        err instanceof Error ? err.message : 'Gagal membuat server.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="create-srv-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-server-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) handleCloseModal();
          }}
        >
          <motion.div
            key="create-srv-dialog"
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="zh-card-lg w-full max-w-2xl bg-[var(--card)] overflow-hidden max-h-[92vh] flex flex-col"
          >
            <div className="px-5 py-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <span className="zh-qi !w-9 !h-9 !rounded-[11px] bg-[rgb(var(--acc))]">
                  <ZhIconPlus className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <h2 id="create-server-title" className="text-base font-bold text-[var(--text)] truncate">
                    Buat Server Baru
                  </h2>
                  {hostInfo && (
                    <p className="text-[11px] font-mono text-[var(--dim)] mt-0.5 tabular-nums truncate">
                      Tersedia: {hostInfo.availableMemoryMb} MB · {hostInfo.availableCpuPercent}% CPU · Maks 1 GB / 35%
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                aria-label="Tutup modal buat server"
                className="zh-ib !w-9 !h-9 !rounded-[11px]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              {isAdmin && ownerOptions.length > 0 && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="srv-owner"
                    className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]"
                  >
                    Pemilik Server
                  </label>
                  <select
                    id="srv-owner"
                    value={effectiveOwnerId}
                    onChange={(e) =>
                      setOwnerSelection({ key: ownerSelectionKey, id: e.target.value })
                    }
                    className="zh-inp text-xs font-medium"
                  >
                    {ownerOptions.map((u) => (
                      <option key={u.id} value={u.id} disabled={Boolean(u.suspended)}>
                        {u.name} ({u.email}) — {u.role}
                        {u.suspended ? ' [SUSPENDED]' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                <div className="space-y-1.5 min-w-0">
                  <label
                    htmlFor="srv-name"
                    className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)] truncate"
                  >
                    Nama Server
                  </label>
                  <input
                    id="srv-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={48}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="bot-worker-01"
                    className="zh-inp"
                  />
                </div>

                <div className="space-y-1.5 min-w-0">
                  <span className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)] truncate">
                    Runtime Server
                  </span>
                  <div className="zh-seg w-full grid grid-cols-2">
                    <button
                      type="button"
                      onClick={() => handleRuntimeChange('nodejs')}
                      className={runtime === 'nodejs' ? 'on' : ''}
                    >
                      <Box className="w-3.5 h-3.5" />
                      <span>Node.js</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRuntimeChange('python')}
                      className={runtime === 'python' ? 'on' : ''}
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      <span>Python</span>
                    </button>
                  </div>
                </div>
              </div>

              {runtime === 'python' && hostInfo && !hostInfo.pythonVersion && (
                <div className="zh-warn text-xs">
                  <ZhIconAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    Runtime <span className="font-mono font-bold">python3</span> tidak terdeteksi pada host/container ini. Gunakan runtime <span className="font-bold">Node.js</span> agar server dapat dijalankan.
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <span className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                  Template Awal (Starter Blueprint)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {availableBlueprints.map((bp) => {
                    const active = selectedBlueprint?.id === bp.id;
                    return (
                      <button
                        key={bp.id}
                        type="button"
                        onClick={() => handleBlueprintSelect(bp.id)}
                        className={`zh-card-sm p-3 text-left transition-all cursor-pointer flex flex-col justify-between gap-1.5 ${
                          active
                            ? 'bg-[rgb(var(--acc)/0.22)] -translate-y-0.5'
                            : 'bg-[var(--card2)] hover:bg-[var(--card)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-bold text-[var(--text)] truncate">
                            {bp.name}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />}
                        </div>
                        <p className="text-[11px] text-[var(--dim)] line-clamp-2 leading-snug">
                          {bp.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="srv-startup"
                  className="text-xs font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  <span>Perintah Startup</span>
                </label>
                <input
                  id="srv-startup"
                  type="text"
                  required
                  value={startupCommand}
                  onChange={(e) => setStartupCommand(e.target.value)}
                  placeholder={runtime === 'nodejs' ? 'node index.js' : 'python3 -u main.py'}
                  className="zh-inp font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="srv-desc"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]"
                >
                  Catatan (Opsional)
                </label>
                <input
                  id="srv-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="REST API, Discord/Telegram bot, atau background worker"
                  className="zh-inp"
                />
              </div>

              <div className="grid grid-cols-2 gap-3.5 sm:gap-4">
                <div className="space-y-1.5 min-w-0">
                  <label
                    htmlFor="srv-mem"
                    className="text-xs font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5 truncate"
                  >
                    <MemoryStick className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Alokasi Memori</span>
                  </label>
                  <select
                    id="srv-mem"
                    value={memoryLimitMb}
                    disabled={memoryOptions.length === 0}
                    onChange={(e) => setSelectedMemoryMb(Number(e.target.value))}
                    className="zh-inp font-mono text-xs"
                  >
                    {memoryOptions.length === 0 ? (
                      <option value={0}>Memori tersedia habis</option>
                    ) : (
                      memoryOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="space-y-1.5 min-w-0">
                  <label
                    htmlFor="srv-cpu"
                    className="text-xs font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5 truncate"
                  >
                    <Cpu className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Batas CPU</span>
                  </label>
                  <select
                    id="srv-cpu"
                    value={cpuLimitPercent}
                    disabled={cpuOptions.length === 0}
                    onChange={(e) => setSelectedCpuPercent(Number(e.target.value))}
                    className="zh-inp font-mono text-xs"
                  >
                    {cpuOptions.length === 0 ? (
                      <option value={0}>Batas CPU habis</option>
                    ) : (
                      cpuOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div className="zh-card-sm bg-[var(--card2)] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-xs font-bold text-[var(--text)]">
                  Auto-restart otomatis saat proses berhenti
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoRestart}
                  aria-label="Aktifkan auto-restart otomatis"
                  onClick={() => setAutoRestart((v) => !v)}
                  className={`zh-sw ${autoRestart ? 'on' : ''}`}
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  disabled={submitting}
                  className="zh-btn sec sm"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting || resourceUnavailable}
                  className="zh-btn sm"
                >
                  {submitting ? 'Membuat...' : 'Buat Server'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
