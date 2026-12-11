'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import { motion } from 'motion/react';
import {
  CalendarClock,
  CheckCircle2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type {
  ScheduleActionType,
  ScheduleFrequency,
  ServerSchedule,
} from '@/lib/types';

interface ServerSchedulesTabProps {
  serverId: string;
  isSuspended?: boolean;
}

const FREQUENCY_LABELS: Record<ScheduleFrequency, string> = {
  every_15m: 'Setiap 15 Menit',
  hourly: 'Setiap Jam',
  every_6h: 'Setiap 6 Jam',
  daily: 'Harian',
};

const ACTION_LABELS: Record<ScheduleActionType, string> = {
  power_restart: 'Restart Server',
  power_start: 'Start Server',
  power_stop: 'Stop Server',
  backup: 'Buat Snapshot Backup',
  console_command: 'Kirim Perintah Console',
};

function formatRel(iso: string | null): string {
  if (!iso) return 'Belum pernah';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
  } catch {
    return '—';
  }
}

export default function ServerSchedulesTab({
  serverId,
  isSuspended = false,
}: ServerSchedulesTabProps) {
  const { domainVersions } = usePanel();
  const schedulesVersion = domainVersions[`server:${serverId}:schedules`] || 0;
  const [schedules, setSchedules] = useState<ServerSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<ScheduleFrequency>('daily');
  const [timeOfDay, setTimeOfDay] = useState('03:00');
  const [action, setAction] = useState<ScheduleActionType>('power_restart');
  const [payload, setPayload] = useState('');

  const [editingSchedule, setEditingSchedule] = useState<ServerSchedule | null>(null);
  const [editName, setEditName] = useState('');
  const [editFrequency, setEditFrequency] = useState<ScheduleFrequency>('daily');
  const [editTimeOfDay, setEditTimeOfDay] = useState('03:00');
  const [editAction, setEditAction] = useState<ScheduleActionType>('power_restart');
  const [editPayload, setEditPayload] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const fetchSchedules = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{ schedules: ServerSchedule[] }>(
          `/api/servers/${encodeURIComponent(serverId)}/schedules`
        );
        setSchedules(res.schedules || []);
      } catch (err) {
        if (!silent) {
          void showErrorToast(
            'Gagal Memuat Jadwal',
            err instanceof Error ? err.message : 'Tidak dapat memuat jadwal otomatisasi.'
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
        const res = await apiFetch<{ schedules: ServerSchedule[] }>(
          `/api/servers/${encodeURIComponent(serverId)}/schedules`
        );
        if (active) setSchedules(res.schedules || []);
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Jadwal',
            err instanceof Error ? err.message : 'Tidak dapat memuat jadwal otomatisasi.'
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
    if (schedulesVersion <= 0) return;
    const timer = setTimeout(() => {
      void fetchSchedules(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [schedulesVersion, fetchSchedules]);

  const summary = useMemo(() => {
    const activeCount = schedules.filter((s) => s.enabled).length;
    const pausedCount = schedules.length - activeCount;
    const errorCount = schedules.filter((s) => s.lastRunStatus === 'error').length;
    return { total: schedules.length, activeCount, pausedCount, errorCount };
  }, [schedules]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) {
      await showErrorAlert('Nama Tidak Valid', 'Masukkan nama jadwal minimal 2 karakter.');
      return;
    }
    if (action === 'console_command' && !payload.trim()) {
      await showErrorAlert('Perintah Wajib', 'Isi perintah console yang ingin dijalankan.');
      return;
    }

    setCreating(true);
    try {
      const res = await apiFetch<{ schedule: ServerSchedule }>(
        `/api/servers/${encodeURIComponent(serverId)}/schedules`,
        {
          method: 'POST',
          body: wrapTransportBody({
            name: name.trim(),
            frequency,
            ...(frequency === 'daily' ? { timeOfDay } : {}),
            action,
            ...(action === 'console_command' ? { payload: payload.trim() } : {}),
            enabled: true,
          }),
        }
      );
      setSchedules((prev) => [res.schedule, ...prev]);
      setName('');
      setPayload('');
      void showSuccessToast('Jadwal otomatis ditambahkan', res.schedule.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Jadwal',
        err instanceof Error ? err.message : 'Gagal menyimpan jadwal baru.'
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleToggle(schedule: ServerSchedule) {
    setBusyId(schedule.id);
    try {
      const res = await apiFetch<{ schedule: ServerSchedule }>(
        `/api/servers/${encodeURIComponent(serverId)}/schedules`,
        {
          method: 'PATCH',
          body: wrapTransportBody({ scheduleId: schedule.id, action: 'toggle' }),
        }
      );
      setSchedules((prev) => prev.map((s) => (s.id === schedule.id ? res.schedule : s)));
      void showSuccessToast(
        res.schedule.enabled ? 'Jadwal diaktifkan' : 'Jadwal dijeda',
        res.schedule.name
      );
    } catch (err) {
      void showErrorToast(
        'Gagal Mengubah Jadwal',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunNow(schedule: ServerSchedule) {
    setBusyId(schedule.id);
    try {
      const res = await apiFetch<{ schedule: ServerSchedule }>(
        `/api/servers/${encodeURIComponent(serverId)}/schedules`,
        {
          method: 'PATCH',
          body: wrapTransportBody({ scheduleId: schedule.id, action: 'run' }),
        }
      );
      setSchedules((prev) => prev.map((s) => (s.id === schedule.id ? res.schedule : s)));
      if (res.schedule.lastRunStatus === 'error') {
        void showErrorToast('Eksekusi jadwal gagal', res.schedule.lastRunMessage || 'Cek status server.');
      } else {
        void showSuccessToast('Jadwal dijalankan', res.schedule.lastRunMessage || res.schedule.name);
      }
    } catch (err) {
      void showErrorToast(
        'Gagal Menjalankan Jadwal',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat eksekusi.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingSchedule || isSuspended) return;
    if (editName.trim().length < 2) {
      await showErrorAlert('Nama Tidak Valid', 'Masukkan nama jadwal minimal 2 karakter.');
      return;
    }
    if (editAction === 'console_command' && !editPayload.trim()) {
      await showErrorAlert('Perintah Wajib', 'Isi perintah console yang ingin dijalankan.');
      return;
    }

    setSavingEdit(true);
    try {
      const res = await apiFetch<{ schedule: ServerSchedule }>(
        `/api/servers/${encodeURIComponent(serverId)}/schedules`,
        {
          method: 'PATCH',
          body: wrapTransportBody({
            scheduleId: editingSchedule.id,
            name: editName.trim(),
            frequency: editFrequency,
            ...(editFrequency === 'daily' ? { timeOfDay: editTimeOfDay } : {}),
            taskAction: editAction,
            ...(editAction === 'console_command' ? { payload: editPayload.trim() } : { payload: '' }),
          }),
        }
      );
      setSchedules((prev) =>
        prev.map((s) => (s.id === editingSchedule.id ? res.schedule : s))
      );
      setEditingSchedule(null);
      void showSuccessToast('Jadwal diperbarui', res.schedule.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Jadwal',
        err instanceof Error ? err.message : 'Gagal menyimpan perubahan jadwal.'
      );
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(schedule: ServerSchedule) {
    const confirmed = await showConfirmDialog({
      title: `Hapus jadwal "${schedule.name}"?`,
      text: 'Tugas otomatis ini tidak akan dijalankan lagi di masa mendatang.',
      confirmText: 'Ya, Hapus',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyId(schedule.id);
    try {
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/schedules`, {
        method: 'PATCH',
        body: wrapTransportBody({ scheduleId: schedule.id, action: 'delete' }),
      });
      setSchedules((prev) => prev.filter((s) => s.id !== schedule.id));
      if (editingSchedule?.id === schedule.id) setEditingSchedule(null);
      void showSuccessToast('Jadwal dihapus', schedule.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Jadwal',
        err instanceof Error ? err.message : 'Gagal menghapus jadwal.'
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-12">
      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Total Jadwal</div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            {summary.total} <span className="text-xs font-normal text-zinc-500">/ 20</span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Otomasi daemon server</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Status Aktif</div>
          <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
            {summary.activeCount}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Siap berjalan sesuai interval</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Dijeda</div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-700 dark:text-zinc-300 mt-0.5">
            {summary.pausedCount}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Menunggu diaktifkan ulang</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Eksekusi Error</div>
          <div
            className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
              summary.errorCount > 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-zinc-900 dark:text-zinc-100'
            }`}
          >
            {summary.errorCount}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Pemeriksaan tiap 20 detik</div>
        </div>
      </div>

      {/* Create Form */}
      <form
        onSubmit={handleCreate}
        className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-3.5"
      >
        <div className="flex items-center gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
          <CalendarClock className="w-4 h-4 text-cyan-500 shrink-0" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
            Tambah Jadwal Tugas Otomatis
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="sch-name" className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              Nama Jadwal
            </label>
            <input
              id="sch-name"
              type="text"
              required
              minLength={2}
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Restart Harian / Backup Malam"
              className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
            />
          </div>

          <div className="space-y-1.5 min-w-0">
            <label htmlFor="sch-freq" className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              Frekuensi
            </label>
            <select
              id="sch-freq"
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as ScheduleFrequency)}
              className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 cursor-pointer"
            >
              <option value="every_15m">Setiap 15 Menit</option>
              <option value="hourly">Setiap Jam</option>
              <option value="every_6h">Setiap 6 Jam</option>
              <option value="daily">Harian (Jam Tertentu)</option>
            </select>
          </div>

          {frequency === 'daily' && (
            <div className="space-y-1.5 min-w-0">
              <label htmlFor="sch-time" className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                Jam Eksekusi (WIB/Server)
              </label>
              <input
                id="sch-time"
                type="time"
                value={timeOfDay}
                onChange={(e) => setTimeOfDay(e.target.value)}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
              />
            </div>
          )}

          <div className="space-y-1.5 min-w-0">
            <label htmlFor="sch-action" className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              Aksi Tugas
            </label>
            <select
              id="sch-action"
              value={action}
              onChange={(e) => setAction(e.target.value as ScheduleActionType)}
              className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 cursor-pointer"
            >
              <option value="power_restart">Restart Server</option>
              <option value="backup">Buat Snapshot Backup</option>
              <option value="power_start">Start Server</option>
              <option value="power_stop">Stop Server</option>
              <option value="console_command">Kirim Perintah Console</option>
            </select>
          </div>

          {action === 'console_command' && (
            <div className="space-y-1.5 min-w-0 sm:col-span-2">
              <label htmlFor="sch-payload" className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                Perintah Console (stdin)
              </label>
              <input
                id="sch-payload"
                type="text"
                required
                maxLength={200}
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                placeholder="Contoh: save-all atau ping"
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-zinc-500">
            Jadwal berjalan otomatis selama proses panel aktif.
          </span>
          <button
            type="submit"
            disabled={isSuspended || creating || schedules.length >= 20}
            className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{creating ? 'Menyimpan...' : 'Simpan Jadwal'}</span>
          </button>
        </div>
      </form>

      {editingSchedule && (
        <form
          onSubmit={handleSaveEdit}
          className="bg-zinc-50 dark:bg-zinc-900/70 border border-cyan-500/40 rounded-lg p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
            <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Ubah Jadwal: {editingSchedule.name}
            </span>
            <button
              type="button"
              onClick={() => setEditingSchedule(null)}
              aria-label="Tutup edit jadwal"
              className="w-7 h-7 rounded flex items-center justify-center text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              required
              minLength={2}
              maxLength={60}
              aria-label="Edit nama jadwal"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs focus:outline-none focus:border-cyan-600"
            />
            <select
              aria-label="Edit frekuensi jadwal"
              value={editFrequency}
              onChange={(e) => setEditFrequency(e.target.value as ScheduleFrequency)}
              className="h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs focus:outline-none focus:border-cyan-600"
            >
              <option value="every_15m">Setiap 15 Menit</option>
              <option value="hourly">Setiap Jam</option>
              <option value="every_6h">Setiap 6 Jam</option>
              <option value="daily">Harian (Jam Tertentu)</option>
            </select>
            {editFrequency === 'daily' && (
              <input
                type="time"
                aria-label="Edit jam jadwal"
                value={editTimeOfDay}
                onChange={(e) => setEditTimeOfDay(e.target.value)}
                className="h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none focus:border-cyan-600"
              />
            )}
            <select
              aria-label="Edit aksi jadwal"
              value={editAction}
              onChange={(e) => setEditAction(e.target.value as ScheduleActionType)}
              className="h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs focus:outline-none focus:border-cyan-600"
            >
              <option value="power_restart">Restart Server</option>
              <option value="backup">Buat Snapshot Backup</option>
              <option value="power_start">Start Server</option>
              <option value="power_stop">Stop Server</option>
              <option value="console_command">Kirim Perintah Console</option>
            </select>
            {editAction === 'console_command' && (
              <input
                type="text"
                required
                maxLength={200}
                aria-label="Edit perintah console"
                value={editPayload}
                onChange={(e) => setEditPayload(e.target.value)}
                placeholder="Perintah console..."
                className="sm:col-span-2 h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none focus:border-cyan-600"
              />
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingSchedule(null)}
              className="h-8 px-3 rounded border border-zinc-300 dark:border-zinc-700 text-xs font-medium cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSuspended || savingEdit}
              className="h-8 px-3.5 rounded bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Schedules List */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
            Daftar Tugas Terjadwal
          </span>
          <button
            type="button"
            onClick={() => void fetchSchedules(false)}
            disabled={loading}
            className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading ? (
          <div className="p-4 space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-2">
                <div className="space-y-1.5 flex-1">
                  <ShimmerBlock className="h-4 w-44" />
                  <ShimmerBlock className="h-3 w-64" />
                </div>
                <ShimmerBlock className="h-8 w-36 rounded" />
              </div>
            ))}
          </div>
        ) : schedules.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Belum ada jadwal tugas otomatis
            </div>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              Buat jadwal restart berkala, pembuatan snapshot backup otomatis, atau pengiriman perintah console secara terjadwal.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {schedules.map((sch, idx) => {
              const isBusy = busyId === sch.id;
              return (
                <motion.div
                  key={sch.id}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.14, delay: Math.min(idx * 0.03, 0.15) }}
                  className="p-3.5 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-zinc-50/70 dark:hover:bg-zinc-900/35 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {sch.name}
                      </span>
                      <span
                        className={`text-[10px] font-mono font-semibold uppercase ${
                          sch.enabled
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {sch.enabled ? 'Aktif' : 'Dijeda'}
                      </span>
                      <span className="text-[11px] font-mono text-zinc-500">
                        · {FREQUENCY_LABELS[sch.frequency]}
                        {sch.frequency === 'daily' && sch.timeOfDay ? ` (${sch.timeOfDay})` : ''}
                      </span>
                      <span className="text-[11px] text-zinc-500">
                        · {ACTION_LABELS[sch.action]}
                        {sch.payload ? `: "${sch.payload}"` : ''}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                      <span className="font-mono tabular-nums">
                        Berikutnya: {formatRel(sch.nextRunAt)}
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        {sch.lastRunStatus === 'success' && (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        )}
                        {sch.lastRunStatus === 'error' && (
                          <XCircle className="w-3 h-3 text-red-500 shrink-0" />
                        )}
                        <span>
                          Terakhir: {formatRel(sch.lastRunAt)}
                          {sch.lastRunMessage ? ` (${sch.lastRunMessage})` : ''}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => void handleRunNow(sch)}
                      className="h-8 px-2.5 rounded border border-cyan-500/35 bg-cyan-500/5 hover:bg-cyan-500/15 text-xs font-medium text-cyan-700 dark:text-cyan-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <Play className="w-3 h-3" />
                      <span>Jalankan Sekarang</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => {
                        setEditingSchedule(sch);
                        setEditName(sch.name);
                        setEditFrequency(sch.frequency);
                        setEditTimeOfDay(sch.timeOfDay || '03:00');
                        setEditAction(sch.action);
                        setEditPayload(sch.payload || '');
                      }}
                      className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <Pencil className="w-3 h-3" />
                      <span className="hidden sm:inline">Edit</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => void handleToggle(sch)}
                      className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      {sch.enabled ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                      <span>{sch.enabled ? 'Jeda' : 'Aktifkan'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => void handleDelete(sch)}
                      aria-label={`Hapus jadwal ${sch.name}`}
                      className="h-8 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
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
