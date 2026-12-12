const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileVerifyResult {
  ok: boolean;
  bypassed?: boolean;
  error?: string;
  errorCodes?: string[];
}

function isTurnstileExplicitlyDisabled(): boolean {
  const flag = process.env.TURNSTILE_ENABLED?.trim().toLowerCase();
  return flag === 'false' || flag === '0' || flag === 'off' || flag === 'no';
}

export function getTurnstileSiteKey(): string {
  if (isTurnstileExplicitlyDisabled()) return '';
  return (
    process.env.TURNSTILE_SITE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ||
    ''
  );
}

export function getTurnstileSecretKey(): string {
  if (isTurnstileExplicitlyDisabled()) return '';
  return process.env.TURNSTILE_SECRET_KEY?.trim() || '';
}

export function isTurnstileRequired(): boolean {
  return Boolean(getTurnstileSecretKey());
}

export function isTurnstileFullyConfigured(): boolean {
  return Boolean(getTurnstileSiteKey() && getTurnstileSecretKey());
}

function isPublicRemoteIp(ip: string): boolean {
  if (!ip) return false;
  const trimmed = ip.trim();
  if (
    trimmed === '127.0.0.1' ||
    trimmed === '::1' ||
    trimmed === '0.0.0.0' ||
    trimmed.startsWith('10.') ||
    trimmed.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(trimmed)
  ) {
    return false;
  }
  return /^[a-fA-F0-9:.]{3,64}$/.test(trimmed);
}

export async function verifyTurnstileToken(params: {
  token: string;
  remoteIp?: string;
  expectedAction?: 'login' | 'register';
}): Promise<TurnstileVerifyResult> {
  const secret = getTurnstileSecretKey();
  if (!secret) {
    return { ok: true, bypassed: true };
  }

  const token = typeof params.token === 'string' ? params.token.trim() : '';
  if (!token || token.length > 4096) {
    return {
      ok: false,
      error: 'Selesaikan verifikasi keamanan Cloudflare Turnstile terlebih dahulu.',
      errorCodes: ['missing-input-response'],
    };
  }

  const body = new URLSearchParams();
  body.set('secret', secret);
  body.set('response', token);
  if (params.remoteIp && isPublicRemoteIp(params.remoteIp)) {
    body.set('remoteip', params.remoteIp);
  }

  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(6000),
      cache: 'no-store',
    });

    if (!res.ok) {
      return {
        ok: false,
        error: 'Layanan verifikasi Cloudflare Turnstile sedang sibuk. Silakan coba lagi.',
        errorCodes: [`http-${res.status}`],
      };
    }

    const data = (await res.json()) as {
      success?: boolean;
      action?: string;
      'error-codes'?: string[];
    };

    if (!data?.success) {
      const codes = Array.isArray(data?.['error-codes']) ? data['error-codes'] : [];
      const expired = codes.includes('timeout-or-duplicate');
      return {
        ok: false,
        error: expired
          ? 'Token verifikasi Turnstile sudah kedaluwarsa. Silakan verifikasi ulang.'
          : 'Verifikasi Cloudflare Turnstile gagal. Silakan ulangi tantangan keamanan.',
        errorCodes: codes,
      };
    }

    if (
      params.expectedAction &&
      typeof data.action === 'string' &&
      data.action.length > 0 &&
      data.action !== params.expectedAction
    ) {
      return {
        ok: false,
        error: 'Aksi token keamanan Turnstile tidak sesuai. Muat ulang tantangan dan coba lagi.',
        errorCodes: ['action-mismatch'],
      };
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Tidak dapat menghubungi server Cloudflare Turnstile. Periksa koneksi jaringan server.',
      errorCodes: ['network-error'],
    };
  }
}
