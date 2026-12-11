'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Eye, EyeOff, KeyRound, Save, User, X } from 'lucide-react';
import { apiFetch, setAuthToken } from '@/lib/api';
import { showErrorAlert, showSuccessToast } from '@/lib/alerts';
import { wrapTransportBody } from '@/lib/transport';
import type { PublicUser } from '@/lib/types';

interface ProfileModalProps {
  open: boolean;
  user: PublicUser;
  onClose: () => void;
  onUpdated: (user: PublicUser) => void;
}

function ProfileDialogContent({
  user,
  onClose,
  onUpdated,
}: Omit<ProfileModalProps, 'open'>) {
  const [name, setName] = useState(user.name);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [saving, onClose]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      await showErrorAlert('Nama Tidak Valid', 'Nama minimal 2 karakter.');
      return;
    }
    if (newPassword && newPassword.length < 6) {
      await showErrorAlert('Password Tidak Valid', 'Password baru minimal 6 karakter.');
      return;
    }
    if (newPassword && !currentPassword) {
      await showErrorAlert('Password Saat Ini Wajib', 'Masukkan password saat ini untuk mengubah password.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ user: PublicUser; token?: string }>('/api/auth/me', {
        method: 'PATCH',
        body: wrapTransportBody({
          name: trimmedName,
          ...(newPassword
            ? { currentPassword, newPassword }
            : {}),
        }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      onUpdated(res.user);
      void showSuccessToast('Profil diperbarui', res.user.email);
      onClose();
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Profil',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat menyimpan profil.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <motion.div
      key="profile-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <motion.div
        key="profile-dialog"
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-zinc-500" />
            <h2 id="profile-modal-title" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Pengaturan Akun
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Tutup pengaturan akun"
            className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
              <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="text-[11px] text-zinc-500">Email Terdaftar</div>
                  <div className="font-mono text-zinc-800 dark:text-zinc-200 truncate mt-0.5">
                    {user.email}
                  </div>
                </div>
                <span className="text-[10px] font-mono uppercase text-zinc-500 shrink-0">
                  Role: {user.role}
                </span>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="profile-name"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Nama Tampilan
                </label>
                <input
                  id="profile-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
                />
              </div>

              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-zinc-400" />
                    <span>Ganti Password (Opsional)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((v) => !v)}
                    className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {showPasswords ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showPasswords ? 'Sembunyikan' : 'Tampilkan'}</span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-cur-pw"
                    className="block text-[11px] text-zinc-500 dark:text-zinc-400"
                  >
                    Password Saat Ini
                  </label>
                  <input
                    id="profile-cur-pw"
                    type={showPasswords ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Kosongkan jika tidak ingin mengubah password"
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-new-pw"
                    className="block text-[11px] text-zinc-500 dark:text-zinc-400"
                  >
                    Password Baru
                  </label>
                  <input
                    id="profile-new-pw"
                    type={showPasswords ? 'text' : 'password'}
                    minLength={newPassword ? 6 : undefined}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimal 6 karakter"
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-900 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
                </button>
              </div>
        </form>
      </motion.div>
    </motion.div>
  );
}

export default function ProfileModal({
  open,
  user,
  onClose,
  onUpdated,
}: ProfileModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <ProfileDialogContent
          key={`${user.id}-${user.name}`}
          user={user}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      )}
    </AnimatePresence>
  );
}
