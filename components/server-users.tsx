'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Ban,
  CheckSquare,
  Crown,
  Pencil,
  Save,
  Shield,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import {
  ALL_SERVER_PERMISSIONS,
  SERVER_PERMISSION_META,
  SUBUSER_ROLE_PRESETS,
} from '@/lib/permissions';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type { ServerPermission, ServerSubuser } from '@/lib/types';

interface ServerUsersTabProps {
  serverId: string;
  isSuspended?: boolean;
}

interface OwnerInfo {
  id: string;
  name: string;
  email: string;
  role: string;
}

const PERMISSION_GROUPS: ('Console & Power' | 'File & Backup' | 'Otomasi & Akses')[] = [
  'Console & Power',
  'File & Backup',
  'Otomasi & Akses',
];

export default function ServerUsersTab({ serverId, isSuspended = false }: ServerUsersTabProps) {
  const { domainVersions } = usePanel();
  const subusersVersion = domainVersions[`server:${serverId}:subusers`] || 0;
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const [subusers, setSubusers] = useState<ServerSubuser[]>([]);
  const [loading, setLoading] = useState(true);

  const [email, setEmail] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<ServerPermission[]>(
    SUBUSER_ROLE_PRESETS[0].permissions
  );
  const [saving, setSaving] = useState(false);

  const [editingSubuser, setEditingSubuser] = useState<ServerSubuser | null>(null);
  const [editPerms, setEditPerms] = useState<ServerPermission[]>([]);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const loadSubusers = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{ owner: OwnerInfo | null; subusers: ServerSubuser[] }>(
          `/api/servers/${encodeURIComponent(serverId)}/users`
        );
        setOwner(res.owner);
        setSubusers(res.subusers || []);
      } catch (err) {
        if (!silent) {
          void showErrorToast(
            'Gagal Memuat Kolaborator',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar sub-user.'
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
        const res = await apiFetch<{ owner: OwnerInfo | null; subusers: ServerSubuser[] }>(
          `/api/servers/${encodeURIComponent(serverId)}/users`
        );
        if (active) {
          setOwner(res.owner);
          setSubusers(res.subusers || []);
        }
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Kolaborator',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar sub-user.'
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
    if (subusersVersion <= 0) return;
    const timer = setTimeout(() => {
      void loadSubusers(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [subusersVersion, loadSubusers]);

  function togglePerm(
    list: ServerPermission[],
    setter: React.Dispatch<React.SetStateAction<ServerPermission[]>>,
    perm: ServerPermission
  ) {
    setter(list.includes(perm) ? list.filter((p) => p !== perm) : [...list, perm]);
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (isSuspended || !email.trim()) return;
    if (selectedPerms.length === 0) {
      await showErrorAlert('Pilih Izin', 'Pilih minimal satu izin akses untuk kolaborator.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ subuser: ServerSubuser }>(
        `/api/servers/${encodeURIComponent(serverId)}/users`,
        {
          method: 'POST',
          body: wrapTransportBody({
            email: email.trim(),
            permissions: selectedPerms,
          }),
        }
      );
      setSubusers((prev) => {
        const exists = prev.some((s) => s.id === res.subuser.id);
        return exists
          ? prev.map((s) => (s.id === res.subuser.id ? res.subuser : s))
          : [res.subuser, ...prev];
      });
      setEmail('');
      void showSuccessToast('Kolaborator ditambahkan', res.subuser.email);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menambahkan Kolaborator',
        err instanceof Error ? err.message : 'Pastikan email sudah terdaftar di panel ini.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (isSuspended || !editingSubuser) return;
    if (editPerms.length === 0) {
      await showErrorAlert('Pilih Izin', 'Minimal satu izin harus dipilih.');
      return;
    }

    setUpdatingId(editingSubuser.id);
    try {
      const res = await apiFetch<{ subuser: ServerSubuser }>(
        `/api/servers/${encodeURIComponent(serverId)}/users`,
        {
          method: 'PATCH',
          body: wrapTransportBody({
            subuserId: editingSubuser.id,
            permissions: editPerms,
          }),
        }
      );
      setSubusers((prev) => prev.map((s) => (s.id === res.subuser.id ? res.subuser : s)));
      setEditingSubuser(null);
      void showSuccessToast('Izin kolaborator diperbarui', res.subuser.email);
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Izin',
        err instanceof Error ? err.message : 'Gagal memperbarui hak akses.'
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleRemove(sub: ServerSubuser) {
    if (isSuspended) return;
    const confirmed = await showConfirmDialog({
      title: `Cabut akses "${sub.name}"?`,
      text: `Akun ${sub.email} tidak akan lagi dapat mengakses console, file, atau kontrol server ini.`,
      confirmText: 'Ya, Cabut Akses',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setUpdatingId(sub.id);
    try {
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/users`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'delete', subuserId: sub.id }),
      });
      setSubusers((prev) => prev.filter((s) => s.id !== sub.id));
      if (editingSubuser?.id === sub.id) setEditingSubuser(null);
      void showSuccessToast('Akses kolaborator dicabut', sub.email);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mencabut Akses',
        err instanceof Error ? err.message : 'Gagal mencabut akses.'
      );
    } finally {
      setUpdatingId(null);
    }
  }

  function renderPermissionMatrix(
    current: ServerPermission[],
    setter: React.Dispatch<React.SetStateAction<ServerPermission[]>>
  ) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {PERMISSION_GROUPS.map((group) => {
          const items = SERVER_PERMISSION_META.filter((m) => m.group === group);
          return (
            <div
              key={group}
              className="bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800 rounded-md p-3 space-y-2"
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 pb-1.5 border-b border-zinc-100 dark:border-zinc-800/80">
                {group}
              </div>
              <div className="space-y-1.5">
                {items.map((meta) => {
                  const checked = current.includes(meta.id);
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => togglePerm(current, setter, meta.id)}
                      className="w-full text-left flex items-start gap-2 py-1 rounded hover:bg-zinc-50 dark:hover:bg-zinc-900/60 px-1 transition-colors cursor-pointer"
                    >
                      {checked ? (
                        <CheckSquare className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0 mt-0.5" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-zinc-400 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200 leading-tight">
                          {meta.label}
                        </div>
                        <div className="text-[11px] text-zinc-500 leading-snug mt-0.5">
                          {meta.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-12">
      {/* Owner Bar */}
      <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:px-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Crown className="w-4 h-4 text-amber-500 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              Pemilik Utama: {owner ? owner.name : 'Memuat...'}
            </div>
            <div className="text-[11px] font-mono text-zinc-500 truncate">
              {owner ? owner.email : '—'}
            </div>
          </div>
        </div>
        <div className="text-[11px] font-mono text-zinc-500 tabular-nums">
          {subusers.length} kolaborator aktif · Akses granular per izin
        </div>
      </div>

      {isSuspended && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-2.5 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <Ban className="w-4 h-4 shrink-0 text-red-500" />
          <span>Server sedang disuspend. Perubahan kolaborator dan hak akses dikunci sementara.</span>
        </div>
      )}

      {/* Invite Form */}
      <form
        onSubmit={handleInvite}
        className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-cyan-500 shrink-0" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
              Undang Kolaborator (Sub-User)
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-zinc-500">Preset cepat:</span>
            {SUBUSER_ROLE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setSelectedPerms([...preset.permissions])}
                title={preset.description}
                className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-cyan-500/50 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <input
            type="email"
            required
            disabled={isSuspended}
            aria-label="Email akun terdaftar"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="email-kolaborator@domain.com"
            className="flex-1 h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isSuspended || saving || selectedPerms.length === 0}
            className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{saving ? 'Menyimpan...' : `Berikan Akses (${selectedPerms.length} izin)`}</span>
          </button>
        </div>

        {renderPermissionMatrix(selectedPerms, setSelectedPerms)}
      </form>

      {/* Edit Modal / Inline Drawer */}
      {editingSubuser && (
        <form
          onSubmit={handleSaveEdit}
          className="bg-zinc-50 dark:bg-zinc-900/70 border border-cyan-500/40 rounded-lg p-4 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Ubah Izin: {editingSubuser.name} ({editingSubuser.email})
              </div>
              <div className="text-[11px] text-zinc-500">
                Terapkan izin baru secara langsung tanpa memutus akun dari panel.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setEditingSubuser(null)}
              aria-label="Tutup edit izin"
              className="w-7 h-7 rounded flex items-center justify-center text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {renderPermissionMatrix(editPerms, setEditPerms)}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingSubuser(null)}
              className="h-8 px-3 rounded border border-zinc-300 dark:border-zinc-700 text-xs font-medium cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSuspended || updatingId === editingSubuser.id || editPerms.length === 0}
              className="h-8 px-3.5 rounded bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Simpan Izin</span>
            </button>
          </div>
        </form>
      )}

      {/* Collaborator List */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
          <Users className="w-3.5 h-3.5 text-zinc-400" />
          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
            Kolaborator Server Ini
          </span>
        </div>

        {loading ? (
          <div className="p-4 space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-2">
                <div className="space-y-1.5 flex-1">
                  <ShimmerBlock className="h-4 w-40" />
                  <ShimmerBlock className="h-3 w-64" />
                </div>
                <ShimmerBlock className="h-8 w-28 rounded" />
              </div>
            ))}
          </div>
        ) : subusers.length === 0 ? (
          <div className="py-12 px-4 text-center space-y-2">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Belum ada kolaborator di server ini
            </div>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              Undang anggota tim dengan memilih izin spesifik seperti akses Console saja, File Manager, atau Backup.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {subusers.map((sub, idx) => {
              const isBusy = updatingId === sub.id;
              return (
                <motion.div
                  key={sub.id}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.14, delay: Math.min(idx * 0.03, 0.15) }}
                  className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {sub.name}
                      </span>
                      <span className="text-[11px] font-mono text-zinc-500">{sub.email}</span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-600 dark:text-cyan-400">
                        <Shield className="w-3 h-3" />
                        <span>
                          {sub.permissions.length} / {ALL_SERVER_PERMISSIONS.length} izin
                        </span>
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate">
                      {sub.permissions.join(' · ')}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => {
                        setEditingSubuser(sub);
                        setEditPerms([...sub.permissions]);
                      }}
                      className="h-8 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-45"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Ubah Izin</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSuspended || isBusy}
                      onClick={() => void handleRemove(sub)}
                      className="h-8 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-45"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Cabut</span>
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
