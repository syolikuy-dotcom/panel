'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import { Eye, EyeOff, Lock, Mail, Moon, Sun, User } from 'lucide-react';
import { apiFetch, setAuthToken } from '@/lib/api';
import { saveThemeMode, useThemeMode } from '@/lib/theme';
import { wrapTransportBody } from '@/lib/transport';
import { showErrorAlert, showSuccessToast } from '@/lib/alerts';
import type { PublicUser } from '@/lib/types';

interface AuthScreenProps {
  initialMode?: 'login' | 'register';
  onAuthenticated?: (user: PublicUser) => void;
}

function getSafeNextPath(): string {
  if (typeof window === 'undefined') return '/';
  try {
    const nextParam = new URLSearchParams(window.location.search).get('next');
    if (nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')) {
      return nextParam;
    }
  } catch {
  }
  return '/';
}

function getPasswordStrength(pw: string): { score: number; label: string; colorClass: string } {
  if (!pw) return { score: 0, label: '', colorClass: 'bg-zinc-200 dark:bg-zinc-800' };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[0-9]/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) score += 1;

  if (score <= 1) return { score: 1, label: 'Lemah', colorClass: 'bg-red-500' };
  if (score === 2) return { score: 2, label: 'Sedang', colorClass: 'bg-amber-500' };
  if (score === 3) return { score: 3, label: 'Baik', colorClass: 'bg-cyan-500' };
  return { score: 4, label: 'Kuat', colorClass: 'bg-emerald-500' };
}

export default function AuthScreen({
  initialMode = 'login',
  onAuthenticated,
}: AuthScreenProps) {
  const router = useRouter();
  const themeMode = useThemeMode();

  const mode = initialMode;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  const strength = useMemo(() => getPasswordStrength(password), [password]);

  useEffect(() => {
    const safeNext = getSafeNextPath();
    let active = true;
    async function checkExistingSession() {
      try {
        const res = await apiFetch<{ user: PublicUser | null }>('/api/auth/me');
        if (active && res.user) {
          if (onAuthenticated) {
            onAuthenticated(res.user);
          } else {
            router.replace(safeNext);
          }
        }
      } catch {
      }
    }
    void checkExistingSession();
    return () => {
      active = false;
    };
  }, [onAuthenticated, router]);

  function navigateAuthMode(targetPath: '/login' | '/register', e: React.MouseEvent<HTMLAnchorElement>) {
    const safeNext = getSafeNextPath();
    if (safeNext !== '/') {
      e.preventDefault();
      router.replace(`${targetPath}?next=${encodeURIComponent(safeNext)}`);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        mode === 'login' ? { email, password } : { name, email, password };

      const data = await apiFetch<{ user: PublicUser; token: string }>(endpoint, {
        method: 'POST',
        body: wrapTransportBody(payload),
      });
      setAuthToken(data.token);
      void showSuccessToast(
        mode === 'login' ? 'Berhasil masuk' : 'Akun berhasil dibuat',
        `Selamat datang, ${data.user.name}`
      );
      if (onAuthenticated) {
        onAuthenticated(data.user);
      } else {
        router.replace(getSafeNextPath());
      }
    } catch (err) {
      await showErrorAlert(
        mode === 'login' ? 'Gagal Masuk' : 'Gagal Mendaftar',
        err instanceof Error ? err.message : 'Autentikasi gagal.'
      );
    } finally {
      setLoading(false);
    }
  }

  const isDark = themeMode === 'dark' || themeMode === 'system';

  return (
    <div className="min-h-screen bg-white dark:bg-[#09090B] text-zinc-950 dark:text-zinc-100 flex flex-col justify-between px-4 py-6">
      <header className="max-w-sm w-full mx-auto pt-2 flex items-center justify-between gap-4">
        <span className="text-sm font-bold tracking-tight whitespace-nowrap">cmnty</span>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs font-mono text-zinc-500">Node.js · Python</span>
          <button
            type="button"
            onClick={() => saveThemeMode(isDark ? 'light' : 'dark')}
            aria-label="Ganti tema"
            title="Ganti tema"
            className="w-8 h-8 rounded-md border border-zinc-200 dark:border-zinc-800 flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </header>

      <motion.main
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className="max-w-sm w-full mx-auto my-auto py-10"
      >
        <div className="mb-6">
          <h1 className="text-xl font-bold tracking-tight">
            {mode === 'login' ? 'Masuk ke panel' : 'Buat akun baru'}
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
            {mode === 'login'
              ? 'Masuk untuk mengelola instance, konsol real-time, file, dan metrik server Anda.'
              : 'Buat akun untuk mengelola deployment dan runtime server Anda. Akun pertama otomatis menjadi admin.'}
          </p>
        </div>

        <div
          className="flex items-center gap-6 border-b border-zinc-200 dark:border-zinc-800 mb-6"
          role="tablist"
          aria-label="Mode autentikasi"
        >
          <Link
            href="/login"
            onClick={(e) => navigateAuthMode('/login', e)}
            role="tab"
            aria-selected={mode === 'login'}
            className={`relative pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'login'
                ? 'text-zinc-950 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'
            }`}
          >
            <span>Masuk</span>
            {mode === 'login' && (
              <motion.span
                layoutId="auth-mode-indicator"
                className="absolute inset-x-0 -bottom-px h-0.5 bg-zinc-950 dark:bg-zinc-100"
              />
            )}
          </Link>
          <Link
            href="/register"
            onClick={(e) => navigateAuthMode('/register', e)}
            role="tab"
            aria-selected={mode === 'register'}
            className={`relative pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'register'
                ? 'text-zinc-950 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'
            }`}
          >
            <span>Daftar Akun</span>
            {mode === 'register' && (
              <motion.span
                layoutId="auth-mode-indicator"
                className="absolute inset-x-0 -bottom-px h-0.5 bg-zinc-950 dark:bg-zinc-100"
              />
            )}
          </Link>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Nama Lengkap
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-name"
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Masukkan nama lengkap"
                  className="w-full h-9 pl-9 pr-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="auth-email"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Email
            </label>
            <div className="relative">
              <Mail className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@domain.com"
                className="w-full h-9 pl-9 pr-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="auth-password"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Password
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimal 6 karakter"
                className="w-full h-9 pl-9 pr-9 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-cyan-600 dark:focus:border-cyan-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                className="w-7 h-7 rounded flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>

            {mode === 'register' && password.length > 0 && (
              <div className="space-y-1 pt-1">
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((step) => (
                    <div
                      key={step}
                      className={`h-1 rounded-full transition-colors ${
                        strength.score >= step ? strength.colorClass : 'bg-zinc-200 dark:bg-zinc-800'
                      }`}
                    />
                  ))}
                </div>
                <div className="text-[11px] text-zinc-500 flex items-center justify-between">
                  <span>Kekuatan password</span>
                  <span className="font-medium">{strength.label}</span>
                </div>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-9 px-4 rounded-md bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50 text-xs font-medium transition-opacity cursor-pointer"
          >
            {loading
              ? 'Memproses...'
              : mode === 'login'
              ? 'Masuk'
              : 'Buat Akun'}
          </button>
        </form>
      </motion.main>

      <footer className="max-w-sm w-full mx-auto pb-2 text-[11px] text-zinc-500 flex items-center justify-between">
        <span>Self-hosted Server Panel</span>
        <span className="font-mono">cmnty</span>
      </footer>
    </div>
  );
}
