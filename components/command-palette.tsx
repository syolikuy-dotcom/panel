'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  Archive,
  CalendarClock,
  Cpu,
  Database,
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
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 backdrop-blur-[2px] p-4 pt-[12vh]"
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
            className="w-full max-w-lg rounded-xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
          >
            <Command label="Navigasi cepat panel cmnty" loop>
              <div className="flex items-center gap-2.5 px-3.5 h-12 border-b border-zinc-200 dark:border-zinc-800">
                <Search className="w-4 h-4 text-zinc-400 shrink-0" />
                <Command.Input
                  autoFocus
                  placeholder="Cari server, halaman, atau aksi cepat..."
                  className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Tutup command palette"
                  className="w-7 h-7 rounded flex items-center justify-center text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
                <Command.Empty className="py-10 text-center text-xs text-zinc-500">
                  Tidak ada hasil yang cocok.
                </Command.Empty>

                <Command.Group heading="Navigasi Utama">
                  <Command.Item
                    value="Daftar Server Dashboard Home"
                    onSelect={() => runAndClose(() => router.push('/'))}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Server className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      <span className="truncate font-medium">Daftar Server</span>
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">/</span>
                  </Command.Item>

                  <Command.Item
                    value="Resource Host Hardware CPU RAM Disk"
                    onSelect={() => runAndClose(() => router.push('/host'))}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Cpu className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      <span className="truncate font-medium">Resource Host</span>
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">/host</span>
                  </Command.Item>

                  <Command.Item
                    value="Keamanan API Key Token Sesi Security Audit"
                    onSelect={() => runAndClose(() => router.push('/security'))}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <ShieldCheck className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      <span className="truncate font-medium">Keamanan &amp; API Key</span>
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">/security</span>
                  </Command.Item>

                  {user.role === 'admin' && (
                    <>
                      <Command.Item
                        value="Admin Kelola User Pengguna"
                        onSelect={() => runAndClose(() => router.push('/admin/user'))}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Users className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="truncate font-medium">Kelola User</span>
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">/admin/user</span>
                      </Command.Item>

                      <Command.Item
                        value="Admin Kelola Server Semua Instance"
                        onSelect={() => runAndClose(() => router.push('/admin/server'))}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Server className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="truncate font-medium">Kelola Server (Admin)</span>
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">/admin/server</span>
                      </Command.Item>

                      <Command.Item
                        value="Admin Application API PLTA Key Rate Limit"
                        onSelect={() => runAndClose(() => router.push('/admin/api'))}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <KeyRound className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="truncate font-medium">Application API (plta_)</span>
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">/admin/api</span>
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
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Terminal className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                                <span className="truncate font-medium">{srv.name}</span>
                                <span className="text-[11px] font-mono text-zinc-400 shrink-0">
                                  :{srv.port} · {srv.runtime === 'nodejs' ? 'Node' : 'Python'}
                                </span>
                              </span>
                              <span
                                className={`text-[10px] font-mono shrink-0 ${
                                  isSuspended
                                    ? 'text-red-600 dark:text-red-400 font-semibold'
                                    : 'text-zinc-500'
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
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <FolderOpen className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — File Manager</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Files</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'databases.manage') && (
                            <Command.Item
                              value={`database sqlite sql query ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/databases`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Database className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Database</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Database</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'backups.manage') && (
                            <Command.Item
                              value={`backup snapshot arsip ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/backups`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Archive className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Backup</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Backup</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'schedules.manage') && (
                            <Command.Item
                              value={`jadwal schedule otomatis cron ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/schedules`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <CalendarClock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Jadwal</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Jadwal</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'users.manage') && (
                            <Command.Item
                              value={`kolaborator subuser akses user ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/users`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Users className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Kolaborator</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Akses</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'activity.read') && (
                            <Command.Item
                              value={`aktivitas audit log ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/activity`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Activity className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Aktivitas</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Audit</span>
                            </Command.Item>
                          )}
                          {hasServerPermission(srv.permissions, 'settings.manage') && (
                            <Command.Item
                              value={`settings pengaturan ${srv.name} ${srv.port}`}
                              onSelect={() => runAndClose(() => router.push(`/server/${encoded}/settings`))}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Settings className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">{srv.name} — Pengaturan</span>
                              </span>
                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">Settings</span>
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
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span className="font-medium">Buat Server Baru</span>
                  </Command.Item>

                  <Command.Item
                    value="Profil Akun Ubah Nama Password"
                    onSelect={() => runAndClose(onOpenProfile)}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <UserCog className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span className="font-medium">Pengaturan Akun &amp; Password</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema Light Terang"
                    onSelect={() => runAndClose(() => saveThemeMode('light'))}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <Sun className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span>Gunakan Tema Terang (Light)</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema Dark Gelap"
                    onSelect={() => runAndClose(() => saveThemeMode('dark'))}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <Moon className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span>Gunakan Tema Gelap (Dark)</span>
                  </Command.Item>

                  <Command.Item
                    value="Tema System Otomatis"
                    onSelect={() => runAndClose(() => saveThemeMode('system'))}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <Monitor className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span>Gunakan Tema Sistem</span>
                  </Command.Item>

                  <Command.Item
                    value="Keluar Logout Sign out"
                    onSelect={() => runAndClose(onLogout)}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs text-red-600 dark:text-red-400 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                    <span>Keluar dari Akun</span>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              <div className="px-3.5 py-2 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 flex items-center justify-between text-[11px] text-zinc-500">
                <span>Navigasi cepat dengan ↑↓ dan Enter</span>
                <span className="font-mono">ESC untuk tutup</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
