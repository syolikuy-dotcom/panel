'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  CalendarClock,
  Cpu,
  FolderOpen,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { saveThemeMode } from '@/lib/theme';
import { getStatusDisplayLabel } from '@/lib/console-state';
import { hasServerPermission } from '@/lib/permissions';
import type { PublicUser, ServerWithMetrics } from '@/lib/types';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: PublicUser;
  servers: ServerWithMetrics[];
  onOpenCreateServer: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
}

export default function CommandPalette({
  open,
  onOpenChange,
  user,
  servers,
  onOpenCreateServer,
  onOpenProfile,
  onLogout,
}: CommandPaletteProps) {
  const router = useRouter();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange]);

  function runAndClose(fn: () => void) {
    onOpenChange(false);
    fn();
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cmdk-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 backdrop-blur-[3px] p-4 pt-[12vh]"
          onClick={(e) => {
            if (e.target === e.currentTarget) onOpenChange(false);
          }}
        >
          <motion.div
            key="cmdk-dialog"
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="zh-card-lg w-full max-w-lg overflow-hidden bg-[var(--card)]"
          >
            <Command label="Navigasi cepat panel WanSpace" loop>
              <div className="flex items-center gap-2.5 px-4 h-13 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)]">
                <Search className="w-4 h-4 text-[var(--dim)] shrink-0" />
                <Command.Input
                  autoFocus
                  placeholder="Cari server, halaman, atau aksi cepat..."
                  className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-medium text-[var(--text)] placeholder:text-[var(--mute)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Tutup command palette"
                  className="zh-ib !w-8 !h-8 !rounded-[10px]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <Command.List className="max-h-[360px] overflow-y-auto p-2 space-y-1">
                <Command.Empty className="py-10 text-center text-xs font-semibold text-[var(--dim)]">
                  Tidak ada hasil yang cocok.
                </Command.Empty>

                <Command.Group heading="Navigasi Utama">
                  <Command.Item
                    value="Daftar Server Dashboard Home"
                    onSelect={() => runAndClose(() => router.push('/'))}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Server className="w-4 h-4 text-[var(--dim)] shrink-0" />
                      <span className="truncate font-bold">Daftar Server</span>
                    </span>
                    <span className="zh-tag card2 font-mono">/</span>
                  </Command.Item>

                  <Command.Item
                    value="Resource Host Hardware CPU RAM Disk"
                    onSelect={() => runAndClose(() => router.push('/host'))}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Cpu className="w-4 h-4 text-[var(--dim)] shrink-0" />
                      <span className="truncate font-bold">Resource Host</span>
                    </span>
                    <span className="zh-tag card2 font-mono">/host</span>
                  </Command.Item>

                  <Command.Item
                    value="Keamanan API Key Token Sesi Security Audit"
                    onSelect={() => runAndClose(() => router.push('/security'))}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <ShieldCheck className="w-4 h-4 text-[var(--dim)] shrink-0" />
                      <span className="truncate font-bold">Keamanan &amp; API Key</span>
                    </span>
                    <span className="zh-tag card2 font-mono">/security</span>
                  </Command.Item>

                  {user.role === 'admin' && (
                    <>
                      <Command.Item
                        value="Admin Kelola User Pengguna"
                        onSelect={() => runAndClose(() => router.push('/admin/user'))}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Users className="w-4 h-4 text-[var(--dim)] shrink-0" />
                          <span className="truncate font-bold">Kelola User</span>
                        </span>
                        <span className="zh-tag font-mono">/admin/user</span>
                      </Command.Item>

                      <Command.Item
                        value="Admin Kelola Server Semua Instance"
                        onSelect={() => runAndClose(() => router.push('/admin/server'))}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Server className="w-4 h-4 text-[var(--dim)] shrink-0" />
                          <span className="truncate font-bold">Kelola Server (Admin)</span>
                        </span>
                        <span className="zh-tag font-mono">/admin/server</span>
                      </Command.Item>

                      <Command.Item
                        value="Admin Application API PLTA Key Rate Limit"
                        onSelect={() => runAndClose(() => router.push('/admin/api'))}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <KeyRound className="w-4 h-4 text-[var(--dim)] shrink-0" />
                          <span className="truncate font-bold">Application API (plta_)</span>
                        </span>
                        <span className="zh-tag font-mono">/admin/api</span>
                      </Command.Item>
                    </>
                  )}
                </Command.Group>

                {servers.length > 0 && (
                  <Command.Group heading="Server Anda">
                    {servers.map((srv) => {
                      const encoded = encodeURIComponent(srv.id);
                      const isSuspended = Boolean(srv.suspended);
                      const statusLabel = isSuspended
                        ? 'SUSPENDED'
                        : getStatusDisplayLabel(srv.metrics.status);
                      return (
                        <React.Fragment key={srv.id}>
                          {hasServerPermission(srv.permissions, 'console.read') && (
                            <Command.Item
                              value={`server ${srv.name} ${srv.runtime} ${srv.port} console`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}`))}
                              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Terminal className="w-4 h-4 text-[var(--ok)] shrink-0" />
                                <span className="truncate font-bold">{srv.name}</span>
                                <span className="text-[11px] font-mono text-[var(--dim)] shrink-0">
                                  :{srv.port} · {srv.runtime === 'nodejs' ? 'Node' : 'Python'}
                                </span>
                              </span>
                              <span
                                className={`zh-tag ${
                                  isSuspended
                                    ? 'red'
                                    : srv.metrics.status === 'running'
                                    ? 'acc'
                                    : srv.metrics.status === 'error'
                                    ? 'red'
                                    : 'card2'
                                }`}
                              >
                                {statusLabel}
                              </span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'files.read') && (
                            <Command.Item
                              value={`files file manager ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/files`))}
                              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <FolderOpen className="w-4 h-4 text-[var(--dim)] shrink-0" />
                                <span className="truncate font-medium">{srv.name} — File Manager</span>
                              </span>
                              <span className="zh-tag card2">Files</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'schedules.manage') && (
                            <Command.Item
                              value={`jadwal schedule otomatis cron ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/schedules`))}
                              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <CalendarClock className="w-4 h-4 text-[var(--dim)] shrink-0" />
                                <span className="truncate font-medium">{srv.name} — Jadwal</span>
                              </span>
                              <span className="zh-tag card2">Jadwal</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'activity.read') && (
                            <Command.Item
                              value={`aktivitas audit log ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/activity`))}
                              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Activity className="w-4 h-4 text-[var(--dim)] shrink-0" />
                                <span className="truncate font-medium">{srv.name} — Aktivitas</span>
                              </span>
                              <span className="zh-tag card2">Audit</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'settings.manage') && (
                            <Command.Item
                              value={`settings pengaturan ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/settings`))}
                              className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Settings className="w-4 h-4 text-[var(--dim)] shrink-0" />
                                <span className="truncate font-medium">{srv.name} — Pengaturan</span>
                              </span>
                              <span className="zh-tag card2">Settings</span>
                            </Command.Item>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </Command.Group>
                )}

                <Command.Group heading="Aksi & Preferensi">
                  <Command.Item
                    value="Buat Server Baru Create Instance"
                    onSelect={() => runAndClose(onOpenCreateServer)}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4 text-[var(--ok)] shrink-0" />
                    <span className="font-bold">Buat Server Baru</span>
                  </Command.Item>

                  <Command.Item
                    value="Profil Akun Ubah Nama Password"
                    onSelect={() => runAndClose(onOpenProfile)}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <UserCog className="w-4 h-4 text-[var(--dim)] shrink-0" />
                    <span className="font-bold">Pengaturan Akun &amp; Password</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema Light Terang"
                    onSelect={() => runAndClose(() => saveThemeMode('light'))}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <Sun className="w-4 h-4 text-[var(--dim)] shrink-0" />
                    <span className="font-medium">Gunakan Tema Terang (Light)</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema Dark Gelap"
                    onSelect={() => runAndClose(() => saveThemeMode('dark'))}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <Moon className="w-4 h-4 text-[var(--dim)] shrink-0" />
                    <span className="font-medium">Gunakan Tema Gelap (Dark)</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema System Otomatis"
                    onSelect={() => runAndClose(() => saveThemeMode('system'))}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--text)] cursor-pointer transition-colors"
                  >
                    <Monitor className="w-4 h-4 text-[var(--dim)] shrink-0" />
                    <span className="font-medium">Gunakan Tema Sistem</span>
                  </Command.Item>

                  <Command.Item
                    value="Keluar Logout Sign out"
                    onSelect={() => runAndClose(onLogout)}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-[12px] text-xs text-[var(--red)] font-bold cursor-pointer transition-colors"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Keluar dari Akun</span>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              <div className="px-4 py-2.5 border-t-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between text-[11px] font-semibold text-[var(--dim)]">
                <span>Navigasi cepat dengan ↑↓ dan Enter</span>
                <span className="zh-tag card2 font-mono">ESC</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
