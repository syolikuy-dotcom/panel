'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Palette,
  RefreshCw,
  Save,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '@/lib/api';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import {
  ACCENT_PRESETS,
  saveAccentColor,
  saveThemeMode,
  useAccentColor,
  useThemeMode,
} from '@/lib/theme';
import { wrapTransportBody } from '@/lib/transport';
import { ShimmerBlock } from './skeletons';
import {
  ZhIconActivity,
  ZhIconMoon,
  ZhIconOwnerBadge,
  ZhIconShield,
  ZhIconSun,
  ZhIconUser,
} from './zhaher-icons';
import type { AuditLogEntry, PublicUser } from '@/lib/types';

type SettingsView = 'menu' | 'edit-profile' | 'password' | 'security' | 'activity';

interface SecurityDataResponse {
  user: PublicUser;
  tokenVersion: number;
  logs: AuditLogEntry[];
}

interface ProfileModalProps {
  open: boolean;
  user: PublicUser;
  logsVersion?: number;
  onClose: () => void;
  onUpdated: (user: PublicUser) => void;
}

const VIEW_TITLES: Record<SettingsView, string> = {
  menu: 'Pengaturan Akun',
  'edit-profile': 'Edit Profil',
  password: 'Ubah Password',
  security: 'Keamanan & Sesi',
  activity: 'Riwayat Aktivitas',
};

function formatRel(iso: string | null | undefined): string {
  if (!iso) return 'Belum tercatat';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
  } catch {
    return '—';
  }
}

function ProfileDialogContent({
  user,
  logsVersion = 0,
  onClose,
  onUpdated,
}: Omit<ProfileModalProps, 'open'>) {
  const themeMode = useThemeMode();
  const accentColor = useAccentColor();

  const [view, setView] = useState<SettingsView>('menu');
  const [name, setName] = useState(user.name);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [saving, setSaving] = useState(false);

  const [secData, setSecData] = useState<SecurityDataResponse | null>(null);
  const [secLoading, setSecLoading] = useState(true);
  const [revokingSessions, setRevokingSessions] = useState(false);

  const loadSecurity = useCallback(async (silent = false) => {
    if (!silent) setSecLoading(true);
    try {
      const res = await apiFetch<SecurityDataResponse>('/api/security');
      setSecData(res);
    } catch (err) {
      if (!silent) {
        void showErrorToast(
          'Gagal Memuat Keamanan Akun',
          err instanceof Error ? err.message : 'Tidak dapat memuat data keamanan akun.'
        );
      }
    } finally {
      if (!silent) setSecLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<SecurityDataResponse>('/api/security');
        if (active) setSecData(res);
      } catch {
      } finally {
        if (active) setSecLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (logsVersion <= 0) return;
    const timer = setTimeout(() => {
      void loadSecurity(true);
    }, 80);
    return () => clearTimeout(timer);
  }, [logsVersion, loadSecurity]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !revokingSessions) {
        if (view !== 'menu') {
          setView('menu');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [saving, revokingSessions, view, onClose]);

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      await showErrorAlert('Nama Tidak Valid', 'Nama minimal 2 karakter.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ user: PublicUser; token?: string }>('/api/auth/me', {
        method: 'PATCH',
        body: wrapTransportBody({ name: trimmedName }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      onUpdated(res.user);
      void showSuccessToast('Nama profil diperbarui', res.user.name);
      void loadSecurity(true);
      setView('menu');
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Profil',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat menyimpan nama.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!currentPassword) {
      await showErrorAlert('Password Saat Ini Wajib', 'Masukkan password saat ini terlebih dahulu.');
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      await showErrorAlert('Password Tidak Valid', 'Password baru minimal 6 karakter.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ user: PublicUser; token?: string }>('/api/auth/me', {
        method: 'PATCH',
        body: wrapTransportBody({
          name: user.name,
          currentPassword,
          newPassword,
        }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      onUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      void showSuccessToast('Password berhasil diperbarui', 'Sesi login tetap aktif');
      void loadSecurity(true);
      setView('menu');
    } catch (err) {
      await showErrorAlert(
        'Gagal Mengubah Password',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat mengubah password.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleRevokeAllSessions() {
    const confirmed = await showConfirmDialog({
      title: 'Cabut seluruh sesi di perangkat lain?',
      text: 'Versi token keamanan akan dinaikkan sehingga semua browser atau perangkat lain otomatis keluar. Perangkat ini tetap aktif.',
      confirmText: 'Ya, Cabut Sesi Lain',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setRevokingSessions(true);
    try {
      const res = await apiFetch<{ ok: boolean; token: string; tokenVersion: number }>(
        '/api/security',
        {
          method: 'POST',
          body: wrapTransportBody({ action: 'revoke_sessions' }),
        }
      );
      if (res.token) {
        setAuthToken(res.token);
      }
      setSecData((prev) => (prev ? { ...prev, tokenVersion: res.tokenVersion } : prev));
      void showSuccessToast(
        'Semua sesi lain dicabut',
        `Versi sesi diperbarui ke v${res.tokenVersion}`
      );
      void loadSecurity(true);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mencabut Sesi',
        err instanceof Error ? err.message : 'Gagal memperbarui versi token.'
      );
    } finally {
      setRevokingSessions(false);
    }
  }

  const effectiveTokenVersion = secData?.tokenVersion ?? user.tokenVersion ?? 1;
  const lastLoginAt = secData?.user?.lastLoginAt ?? user.lastLoginAt;
  const activeAccentLabel = ACCENT_PRESETS.find((p) => p.id === accentColor)?.label || 'Ungu';
  const activeThemeLabel =
    themeMode === 'dark' ? 'Gelap' : themeMode === 'light' ? 'Terang' : 'Sistem';

  return (
    <motion.div
      key="profile-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !revokingSessions) onClose();
      }}
    >
      <motion.div
        key="profile-dialog"
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="zh-card-lg w-full max-w-[440px] bg-[var(--card)] overflow-hidden flex flex-col max-h-[88dvh]"
      >
        {/* Telegram-style Compact Top Bar */}
        <div className="px-3.5 sm:px-4 py-3 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {view !== 'menu' && (
              <button
                type="button"
                onClick={() => setView('menu')}
                disabled={saving || revokingSessions}
                aria-label="Kembali ke menu pengaturan"
                className="zh-ib !w-9 !h-9 !rounded-[11px] shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <h2
              id="profile-modal-title"
              className="text-[15px] font-bold text-[var(--text)] truncate"
            >
              {VIEW_TITLES[view]}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving || revokingSessions}
            aria-label="Tutup pengaturan akun"
            className="zh-ib !w-9 !h-9 !rounded-[11px] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:p-4">
          {view === 'menu' && (
            <motion.div
              key="view-menu"
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.14 }}
              className="space-y-4"
            >
              {/* Telegram Centered Profile Hero */}
              <div className="flex flex-col items-center text-center pt-1 pb-2 px-2">
                <span className="w-16 h-16 rounded-[20px] bg-[rgb(var(--acc))] text-[var(--me-t)] border-[2.5px] border-[var(--ink)] shadow-[var(--sh)] grid place-items-center font-bold text-2xl shrink-0">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="mt-2.5 flex items-center justify-center gap-1.5 max-w-full">
                  <span className="text-[17px] font-bold text-[var(--text)] truncate">
                    {user.name}
                  </span>
                  {user.role === 'admin' && <ZhIconOwnerBadge className="w-4 h-4 shrink-0" />}
                </div>
                <p className="mt-0.5 text-xs font-mono text-[var(--dim)] break-all">
                  {user.email} <span aria-hidden="true">·</span>{' '}
                  {user.role === 'admin' ? 'Administrator' : 'Member'}
                </p>
              </div>

              {/* Group 1: Akun */}
              <div className="space-y-1.5">
                <div className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                  Akun
                </div>
                <div className="zh-card-sm bg-[var(--card2)] overflow-hidden divide-y divide-[rgb(var(--wpc)/0.14)]">
                  <button
                    type="button"
                    onClick={() => setView('edit-profile')}
                    className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[rgb(var(--wpc)/0.05)] active:bg-[rgb(var(--wpc)/0.09)] transition-colors cursor-pointer"
                  >
                    <span className="w-9 h-9 rounded-[11px] bg-[rgb(var(--acc)/0.2)] border-[2px] border-[var(--ink)] grid place-items-center text-[var(--text)] shrink-0">
                      <ZhIconUser className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-bold text-[var(--text)]">Edit Profil</div>
                      <div className="text-[11.5px] text-[var(--dim)] truncate">{user.name}</div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[var(--dim)] shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setView('password')}
                    className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[rgb(var(--wpc)/0.05)] active:bg-[rgb(var(--wpc)/0.09)] transition-colors cursor-pointer"
                  >
                    <span className="w-9 h-9 rounded-[11px] bg-[var(--yellow)] border-[2px] border-[var(--ink)] grid place-items-center text-[#241a00] shrink-0">
                      <KeyRound className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-bold text-[var(--text)]">Ubah Password</div>
                      <div className="text-[11.5px] text-[var(--dim)] truncate">
                        Perbarui kata sandi masuk
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[var(--dim)] shrink-0" />
                  </button>
                </div>
              </div>

              {/* Group 2: Tampilan (Tema & Aksen) */}
              <div className="space-y-1.5">
                <div className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                  Tampilan
                </div>
                <div className="zh-card-sm bg-[var(--card2)] p-3.5 space-y-3.5">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[var(--text)] flex items-center gap-1.5">
                        <Palette className="w-3.5 h-3.5 text-[rgb(var(--acc))]" />
                        <span>Mode Tema</span>
                      </span>
                      <span className="font-semibold text-[var(--dim)]">{activeThemeLabel}</span>
                    </div>

                    <div
                      className="zh-seg w-full grid grid-cols-3 !p-1"
                      role="radiogroup"
                      aria-label="Mode tema"
                    >
                      {(
                        [
                          { id: 'dark', label: 'Gelap', icon: ZhIconMoon },
                          { id: 'light', label: 'Terang', icon: ZhIconSun },
                          { id: 'system', label: 'Sistem', icon: Monitor },
                        ] as const
                      ).map((opt) => {
                        const Icon = opt.icon;
                        const active = themeMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => saveThemeMode(opt.id)}
                            className={`${
                              active ? 'on ' : ''
                            }!min-h-[34px] !px-2 !text-[12px] min-w-0`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[rgb(var(--wpc)/0.14)] space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[var(--text)]">Warna Aksen</span>
                      <span className="font-semibold text-[var(--dim)]">{activeAccentLabel}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      {ACCENT_PRESETS.map((preset) => {
                        const on = accentColor === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            title={preset.label}
                            aria-label={`Warna aksen ${preset.label}`}
                            onClick={() => saveAccentColor(preset.id)}
                            style={{ backgroundColor: preset.swatch }}
                            className={`w-8 h-8 rounded-full border-[2.5px] border-[var(--ink)] transition-transform cursor-pointer shrink-0 ${
                              on
                                ? 'scale-110 ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--card2)]'
                                : 'hover:scale-105'
                            }`}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Group 3: Keamanan & Aktivitas */}
              <div className="space-y-1.5">
                <div className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                  Privasi &amp; Keamanan
                </div>
                <div className="zh-card-sm bg-[var(--card2)] overflow-hidden divide-y divide-[rgb(var(--wpc)/0.14)]">
                  <button
                    type="button"
                    onClick={() => setView('security')}
                    className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[rgb(var(--wpc)/0.05)] active:bg-[rgb(var(--wpc)/0.09)] transition-colors cursor-pointer"
                  >
                    <span className="w-9 h-9 rounded-[11px] bg-[var(--ok)] border-[2px] border-[var(--ink)] grid place-items-center text-[#062210] shrink-0">
                      <ZhIconShield className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-bold text-[var(--text)]">
                        Keamanan &amp; Sesi
                      </div>
                      <div className="text-[11.5px] text-[var(--dim)] truncate">
                        Turnstile · Proteksi Anti-Abuse
                      </div>
                    </div>
                    <span className="text-xs font-mono font-bold text-[var(--dim)] tabular-nums shrink-0">
                      v{effectiveTokenVersion}
                    </span>
                    <ChevronRight className="w-4 h-4 text-[var(--dim)] shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setView('activity')}
                    className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[rgb(var(--wpc)/0.05)] active:bg-[rgb(var(--wpc)/0.09)] transition-colors cursor-pointer"
                  >
                    <span className="w-9 h-9 rounded-[11px] bg-[var(--sky)] border-[2px] border-[var(--ink)] grid place-items-center text-[#072136] shrink-0">
                      <ZhIconActivity className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-bold text-[var(--text)]">
                        Riwayat Aktivitas
                      </div>
                      <div className="text-[11.5px] text-[var(--dim)] truncate">
                        Catatan login &amp; perubahan akun
                      </div>
                    </div>
                    <span className="text-xs font-mono font-bold text-[var(--dim)] tabular-nums shrink-0">
                      {secData ? secData.logs.length : '—'}
                    </span>
                    <ChevronRight className="w-4 h-4 text-[var(--dim)] shrink-0" />
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {view === 'edit-profile' && (
            <motion.form
              key="view-edit-profile"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.14 }}
              onSubmit={handleSaveName}
              className="space-y-4"
            >
              <div className="zh-card-sm bg-[var(--card2)] overflow-hidden divide-y divide-[rgb(var(--wpc)/0.14)]">
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <span className="font-bold text-[var(--dim)] shrink-0">Email</span>
                  <span className="font-mono text-[var(--text)] truncate">{user.email}</span>
                </div>
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <span className="font-bold text-[var(--dim)] shrink-0">Peran</span>
                  <span className="font-semibold text-[var(--text)]">
                    {user.role === 'admin' ? 'Administrator' : 'Member'}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="profile-name"
                  className="block text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] px-1"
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
                  className="zh-inp"
                />
                <p className="text-[11.5px] text-[var(--dim)] px-1">
                  Nama ini ditampilkan pada Global Chat dan daftar kolaborator panel.
                </p>
              </div>

              <button type="submit" disabled={saving} className="zh-btn w-full">
                <Save className="w-4 h-4" />
                <span>{saving ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
              </button>
            </motion.form>
          )}

          {view === 'password' && (
            <motion.form
              key="view-password"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.14 }}
              onSubmit={handleSavePassword}
              className="space-y-4"
            >
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-semibold text-[var(--dim)]">
                  Minimal 6 karakter untuk kata sandi baru.
                </span>
                <button
                  type="button"
                  onClick={() => setShowPasswords((v) => !v)}
                  className="zh-btn sec xs shrink-0"
                >
                  {showPasswords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span>{showPasswords ? 'Sembunyikan' : 'Lihat'}</span>
                </button>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-cur-pw"
                    className="block text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] px-1"
                  >
                    Password Saat Ini
                  </label>
                  <input
                    id="profile-cur-pw"
                    type={showPasswords ? 'text' : 'password'}
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Masukkan password saat ini"
                    className="zh-inp"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-new-pw"
                    className="block text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] px-1"
                  >
                    Password Baru
                  </label>
                  <input
                    id="profile-new-pw"
                    type={showPasswords ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimal 6 karakter"
                    className="zh-inp"
                  />
                </div>
              </div>

              <button type="submit" disabled={saving} className="zh-btn w-full">
                <Save className="w-4 h-4" />
                <span>{saving ? 'Menyimpan...' : 'Perbarui Password'}</span>
              </button>
            </motion.form>
          )}

          {view === 'security' && (
            <motion.div
              key="view-security"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.14 }}
              className="space-y-4"
            >
              <div className="zh-card-sm bg-[var(--card2)] overflow-hidden divide-y divide-[rgb(var(--wpc)/0.14)]">
                <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                  <span className="text-xs font-bold text-[var(--dim)]">Versi Token Sesi</span>
                  <span className="text-xs font-mono font-bold text-[var(--text)] tabular-nums">
                    v{effectiveTokenVersion} · HMAC-SHA256
                  </span>
                </div>
                <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                  <span className="text-xs font-bold text-[var(--dim)]">Proteksi Bot &amp; Flood</span>
                  <span className="text-xs font-bold text-[var(--ok)] flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>Aktif</span>
                  </span>
                </div>
                <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                  <span className="text-xs font-bold text-[var(--dim)]">Masuk Terakhir</span>
                  <span className="text-xs font-semibold text-[var(--text)] text-right">
                    {formatRel(lastLoginAt)}
                  </span>
                </div>
              </div>

              <div className="zh-card-sm bg-[var(--card2)] p-3.5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[var(--ok)] shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-bold text-[var(--text)]">
                      Kontrol Sesi Multi-Perangkat
                    </div>
                    <p className="text-xs text-[var(--dim)] leading-relaxed">
                      Cabut semua sesi login di browser atau perangkat lain secara instan jika ada aktivitas mencurigakan.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={revokingSessions}
                  onClick={() => void handleRevokeAllSessions()}
                  className="zh-btn red w-full sm"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{revokingSessions ? 'Memproses...' : 'Cabut Semua Sesi Lain'}</span>
                </button>
              </div>
            </motion.div>
          )}

          {view === 'activity' && (
            <motion.div
              key="view-activity"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.14 }}
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-bold text-[var(--dim)]">
                  Log aktivitas terbaru akun Anda
                </span>
                <button
                  type="button"
                  onClick={() => void loadSecurity(false)}
                  disabled={secLoading}
                  className="zh-btn sec xs shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${secLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="zh-card-sm overflow-hidden bg-[var(--card2)]">
                {secLoading && !secData ? (
                  <div className="p-3.5 space-y-2">
                    <ShimmerBlock className="h-10 w-full rounded-[11px]" />
                    <ShimmerBlock className="h-10 w-full rounded-[11px]" />
                    <ShimmerBlock className="h-10 w-full rounded-[11px]" />
                  </div>
                ) : !secData || secData.logs.length === 0 ? (
                  <div className="py-10 px-4 text-center text-xs font-semibold text-[var(--dim)]">
                    Belum ada catatan aktivitas untuk akun ini.
                  </div>
                ) : (
                  <div className="divide-y divide-[rgb(var(--wpc)/0.14)] max-h-[380px] overflow-y-auto">
                    {secData.logs.map((log) => (
                      <div key={log.id} className="px-3.5 py-2.5 space-y-1 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-bold text-[var(--text)] break-words min-w-0">
                            {log.detail}
                          </span>
                          <span className="text-[11px] font-mono text-[var(--dim)] whitespace-nowrap tabular-nums shrink-0">
                            {formatRel(log.timestamp)}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[var(--dim)] break-all">
                          {log.action}
                          {log.serverName ? ` · ${log.serverName}` : ''} · IP {log.ip}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}

export default function ProfileModal({
  open,
  user,
  logsVersion = 0,
  onClose,
  onUpdated,
}: ProfileModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <ProfileDialogContent
          key={`${user.id}-${user.name}`}
          user={user}
          logsVersion={logsVersion}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      )}
    </AnimatePresence>
  );
}
