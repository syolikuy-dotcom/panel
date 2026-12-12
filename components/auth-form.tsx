'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import { Eye, EyeOff, Globe, Mail, ShieldCheck } from 'lucide-react';
import { apiFetch, setAuthToken } from '@/lib/api';
import {
  ACCENT_PRESETS,
  saveAccentColor,
  saveThemeMode,
  useAccentColor,
  useThemeMode,
} from '@/lib/theme';
import { wrapTransportBody } from '@/lib/transport';
import { showErrorAlert, showSuccessToast } from '@/lib/alerts';
import TurnstileWidget from './turnstile-widget';
import {
  ZhIconBrandLogo,
  ZhIconClock,
  ZhIconFile,
  ZhIconLock,
  ZhIconMoon,
  ZhIconServer,
  ZhIconSun,
  ZhIconTerminal,
  ZhIconUser,
} from './zhaher-icons';
import type { PublicUser } from '@/lib/types';

interface AuthScreenProps {
  initialMode?: 'login' | 'register';
  turnstileSiteKey?: string;
  turnstileRequired?: boolean;
  panelDomain?: string;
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
  if (!pw) return { score: 0, label: '', colorClass: 'bg-[var(--card3)]' };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[0-9]/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) score += 1;

  if (score <= 1) return { score: 1, label: 'Lemah', colorClass: 'bg-[var(--red)]' };
  if (score === 2) return { score: 2, label: 'Sedang', colorClass: 'bg-[var(--yellow)]' };
  if (score === 3) return { score: 3, label: 'Baik', colorClass: 'bg-[var(--sky)]' };
  return { score: 4, label: 'Kuat', colorClass: 'bg-[var(--ok)]' };
}

export default function AuthScreen({
  initialMode = 'login',
  turnstileSiteKey = '',
  turnstileRequired = false,
  panelDomain = 'panel.wanspace.biz.id',
  onAuthenticated,
}: AuthScreenProps) {
  const router = useRouter();
  const themeMode = useThemeMode();
  const accentColor = useAccentColor();

  const mode = initialMode;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetCounter, setTurnstileResetCounter] = useState(0);

  const strength = useMemo(() => getPasswordStrength(password), [password]);
  const turnstileActive = Boolean(turnstileSiteKey);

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

  function navigateAuthMode(
    targetPath: '/login' | '/register',
    e: React.MouseEvent<HTMLAnchorElement>
  ) {
    const safeNext = getSafeNextPath();
    if (safeNext !== '/') {
      e.preventDefault();
      router.replace(`${targetPath}?next=${encodeURIComponent(safeNext)}`);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if ((turnstileActive || turnstileRequired) && !turnstileToken) {
      await showErrorAlert(
        'Verifikasi Keamanan Diperlukan',
        'Selesaikan verifikasi Cloudflare Turnstile terlebih dahulu sebelum melanjutkan.'
      );
      return;
    }

    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        mode === 'login'
          ? { email, password, ...(turnstileToken ? { turnstileToken } : {}) }
          : { name, email, password, ...(turnstileToken ? { turnstileToken } : {}) };

      const data = await apiFetch<{ user: PublicUser; token: string }>(endpoint, {
        method: 'POST',
        body: wrapTransportBody(payload),
      });
      setAuthToken(data.token);
      void showSuccessToast(
        mode === 'login' ? 'Berhasil masuk' : 'Akun berhasil dibuat',
        `Selamat datang di WanSpace, ${data.user.name}`
      );
      if (onAuthenticated) {
        onAuthenticated(data.user);
      } else {
        router.replace(getSafeNextPath());
      }
    } catch (err) {
      setTurnstileToken('');
      setTurnstileResetCounter((c) => c + 1);
      await showErrorAlert(
        mode === 'login' ? 'Gagal Masuk' : 'Gagal Mendaftar',
        err instanceof Error ? err.message : 'Autentikasi gagal.'
      );
    } finally {
      setLoading(false);
    }
  }

  const isDark = themeMode === 'dark';

  return (
    <div className="min-h-dvh text-[var(--text)] flex flex-col justify-between px-4 py-5">
      <header className="max-w-md w-full mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="zh-qi !w-9 !h-9 !rounded-[12px] bg-[rgb(var(--acc))] text-[var(--ink)] shrink-0">
            <ZhIconBrandLogo className="w-5 h-5" />
          </span>
          <div className="leading-none min-w-0">
            <div className="text-[18px] font-bold tracking-tight truncate">WanSpace</div>
            <div className="text-[10.5px] font-mono font-semibold text-[var(--dim)] truncate mt-0.5">
              {panelDomain}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex items-center gap-1.5 mr-1">
            {ACCENT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-label={`Warna aksen ${preset.label}`}
                onClick={() => saveAccentColor(preset.id)}
                style={{ backgroundColor: preset.swatch }}
                className={`w-5 h-5 rounded-full border-[2px] border-[var(--ink)] cursor-pointer transition-transform ${
                  accentColor === preset.id ? 'scale-120 ring-2 ring-[var(--text)]' : 'hover:scale-110'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={() => saveThemeMode(isDark ? 'light' : 'dark')}
            aria-label="Ganti tema"
            title="Ganti tema"
            className="zh-ib !w-10 !h-10"
          >
            {isDark ? <ZhIconSun className="w-4 h-4" /> : <ZhIconMoon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <motion.main
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
        className="max-w-md w-full mx-auto my-auto py-7 flex flex-col items-center"
      >
        <div className="zh-logo mb-5">
          <ZhIconBrandLogo className="w-12 h-12" />
        </div>

        <div className="text-center mb-5">
          <h1 className="text-[28px] sm:text-[32px] font-bold tracking-[-0.04em] leading-tight">
            {mode === 'login' ? 'Masuk ke WanSpace' : 'Buat Akun WanSpace'}
          </h1>
          <p className="text-[13.5px] text-[var(--dim)] mt-1.5 max-w-sm mx-auto">
            {mode === 'login'
              ? 'Kelola instance Node.js & Python, konsol live, file manager, dan jadwal otomatis.'
              : 'Daftarkan akun untuk mulai mengelola server. Akun pertama otomatis menjadi administrator.'}
          </p>
        </div>

        <div className="flex flex-wrap justify-center gap-2 mb-6">
          <span className="zh-chip !h-8 !text-[11.5px] pointer-events-none">
            <ZhIconServer className="w-3.5 h-3.5 text-[var(--ok)]" />
            Node.js &amp; Python
          </span>
          <span className="zh-chip !h-8 !text-[11.5px] pointer-events-none">
            <ZhIconTerminal className="w-3.5 h-3.5 text-[var(--blue)]" />
            Console Live
          </span>
          <span className="zh-chip !h-8 !text-[11.5px] pointer-events-none">
            <ZhIconFile className="w-3.5 h-3.5 text-[var(--yellow)]" />
            File Manager
          </span>
          <span className="zh-chip !h-8 !text-[11.5px] pointer-events-none">
            <ZhIconClock className="w-3.5 h-3.5 text-[var(--pink)]" />
            Jadwal
          </span>
        </div>

        <div className="zh-card-lg w-full p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 pb-3.5 mb-4 border-b-[2px] border-dashed border-[rgb(var(--wpc)/0.16)]">
            <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--dim)]">
              {mode === 'login' ? 'Autentikasi Panel' : 'Registrasi Akun Baru'}
            </span>
            <span className="zh-tag card2 font-mono inline-flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-[var(--ok)]" />
              <span>SSL / Protected</span>
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-[12px] font-bold text-[var(--dim)] mb-1.5"
                >
                  Nama Lengkap
                </label>
                <div className="relative">
                  <ZhIconUser className="w-4 h-4 text-[var(--dim)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={60}
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Masukkan nama lengkap"
                    className="zh-inp !pl-10"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-[12px] font-bold text-[var(--dim)] mb-1.5"
              >
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[var(--dim)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nama@email.com"
                  className="zh-inp !pl-10"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="block text-[12px] font-bold text-[var(--dim)] mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <ZhIconLock className="w-4 h-4 text-[var(--dim)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  maxLength={128}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimal 6 karakter"
                  className="zh-inp !pl-10 !pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                  className="w-8 h-8 rounded-[10px] flex items-center justify-center text-[var(--dim)] hover:text-[var(--text)] absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {mode === 'register' && password.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  <div className="grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`h-2 rounded-full border border-[var(--ink)] transition-colors ${
                          strength.score >= step ? strength.colorClass : 'bg-[var(--card2)]'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="text-[11.5px] font-semibold text-[var(--dim)] flex items-center justify-between">
                    <span>Kekuatan password</span>
                    <span className="font-bold text-[var(--text)]">{strength.label}</span>
                  </div>
                </div>
              )}
            </div>

            <TurnstileWidget
              siteKey={turnstileSiteKey}
              requiredByServer={turnstileRequired}
              theme={isDark ? 'dark' : 'light'}
              action={mode}
              resetTrigger={turnstileResetCounter}
              onTokenChange={setTurnstileToken}
            />

            <button
              type="submit"
              disabled={loading || ((turnstileActive || turnstileRequired) && !turnstileToken)}
              className="zh-btn w-full !h-12 !text-[15px]"
            >
              {loading
                ? 'Memproses...'
                : mode === 'login'
                ? 'Masuk ke WanSpace'
                : 'Buat Akun Sekarang'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.16)] text-center text-[13px] font-semibold text-[var(--dim)]">
            {mode === 'login' ? (
              <>
                Belum punya akun?{' '}
                <Link
                  href="/register"
                  onClick={(e) => navigateAuthMode('/register', e)}
                  className="font-bold text-[var(--text)] underline decoration-[rgb(var(--acc))] decoration-2 underline-offset-4 hover:text-[var(--ok)] transition-colors"
                >
                  Daftar akun
                </Link>
              </>
            ) : (
              <>
                Sudah punya akun?{' '}
                <Link
                  href="/login"
                  onClick={(e) => navigateAuthMode('/login', e)}
                  className="font-bold text-[var(--text)] underline decoration-[rgb(var(--acc))] decoration-2 underline-offset-4 hover:text-[var(--ok)] transition-colors"
                >
                  Masuk sekarang
                </Link>
              </>
            )}
          </div>
        </div>
      </motion.main>

      <footer className="max-w-md w-full mx-auto pt-2 text-[11.5px] font-semibold text-[var(--dim)] flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono">
          <Globe className="w-3.5 h-3.5 text-[var(--ok)]" />
          <span>{panelDomain}</span>
        </span>
        <span>
          Powered by <span className="font-mono font-bold text-[var(--text)]">cmnty</span>
        </span>
      </footer>
    </div>
  );
}
