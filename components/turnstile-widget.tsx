'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          action?: string;
          size?: 'normal' | 'compact' | 'flexible';
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let scriptPromise: Promise<void> | null = null;

function ensureTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-wanspace-turnstile="true"]'
    );
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Script gagal dimuat')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.setAttribute('data-wanspace-turnstile', 'true');
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Gagal memuat Cloudflare Turnstile'));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

interface TurnstileWidgetProps {
  siteKey: string;
  requiredByServer?: boolean;
  theme: 'light' | 'dark';
  action: 'login' | 'register';
  resetTrigger: number;
  onTokenChange: (token: string) => void;
}

function TurnstileChallengeBox({
  siteKey,
  theme,
  action,
  resetTrigger,
  onTokenChange,
}: {
  siteKey: string;
  theme: 'light' | 'dark';
  action: 'login' | 'register';
  resetTrigger: number;
  onTokenChange: (token: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);

  const [status, setStatus] = useState<'loading' | 'ready' | 'verified' | 'error'>('loading');

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    let cancelled = false;
    onTokenChangeRef.current('');

    ensureTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;

        if (widgetIdRef.current) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
          }
          widgetIdRef.current = null;
        }

        containerRef.current.innerHTML = '';

        const widgetId = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme,
          action,
          size: 'flexible',
          callback: (token: string) => {
            if (cancelled) return;
            setStatus('verified');
            onTokenChangeRef.current(token);
          },
          'expired-callback': () => {
            if (cancelled) return;
            setStatus('ready');
            onTokenChangeRef.current('');
          },
          'error-callback': () => {
            if (cancelled) return;
            setStatus('error');
            onTokenChangeRef.current('');
          },
        });

        widgetIdRef.current = widgetId;
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('error');
          onTokenChangeRef.current('');
        }
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, theme, action]);

  useEffect(() => {
    if (resetTrigger <= 0) return;
    let active = true;
    onTokenChangeRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
      }
    }
    queueMicrotask(() => {
      if (active) setStatus('ready');
    });
    return () => {
      active = false;
    };
  }, [resetTrigger]);

  return (
    <div className="rounded-[14px] border-[2px] border-[var(--ink)] bg-[var(--card2)] p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] font-bold">
        <span className="inline-flex items-center gap-1.5 text-[var(--text)]">
          {status === 'verified' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />
          ) : status === 'error' ? (
            <ShieldAlert className="w-3.5 h-3.5 text-[var(--red)] shrink-0" />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--blue)] shrink-0" />
          )}
          <span>Cloudflare Bot Fight</span>
        </span>
        <span
          className={`font-mono text-[10.5px] ${
            status === 'verified'
              ? 'text-[var(--ok)]'
              : status === 'error'
              ? 'text-[var(--red)]'
              : 'text-[var(--dim)]'
          }`}
        >
          {status === 'verified'
            ? 'Terverifikasi'
            : status === 'error'
            ? 'Gagal memuat widget'
            : status === 'loading'
            ? 'Memuat...'
            : 'Menunggu verifikasi'}
        </span>
      </div>

      <div
        ref={containerRef}
        className="min-h-[65px] w-full flex items-center justify-center overflow-hidden rounded-[10px]"
      />
    </div>
  );
}

export default function TurnstileWidget({
  siteKey,
  requiredByServer = false,
  theme,
  action,
  resetTrigger,
  onTokenChange,
}: TurnstileWidgetProps) {
  if (!siteKey) {
    if (requiredByServer) {
      return (
        <div className="rounded-[13px] border-[2px] border-[var(--ink)] bg-[#fff0c2] dark:bg-[#3d3418] px-3 py-2.5 flex items-start gap-2 text-[11.5px] font-semibold text-[#3d2c00] dark:text-[#ffe9a8]">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[var(--red)]" />
          <span>
            Cloudflare Turnstile diaktifkan di server, tetapi <code className="font-mono font-bold">TURNSTILE_SITE_KEY</code> belum diisi pada file <code className="font-mono font-bold">.env</code>.
          </span>
        </div>
      );
    }

    return (
      <div className="rounded-[13px] border-[2px] border-dashed border-[rgb(var(--wpc)/0.22)] bg-[var(--card2)] px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--dim)]">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />
          <span className="truncate">Proteksi Sesi &amp; Rate-Limit Aktif</span>
        </span>
        <span className="font-mono text-[10.5px] opacity-80 shrink-0">CF Turnstile Ready</span>
      </div>
    );
  }

  return (
    <TurnstileChallengeBox
      key={`${siteKey}:${theme}:${action}`}
      siteKey={siteKey}
      theme={theme}
      action={action}
      resetTrigger={resetTrigger}
      onTokenChange={onTokenChange}
    />
  );
}
