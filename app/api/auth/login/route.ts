import { NextRequest, NextResponse } from 'next/server';
import { attachSessionCookie, signSessionToken, toPublicUser, verifyPassword } from '@/lib/auth';
import { getUserByEmail, recordAuditLog, recordUserLoginTime } from '@/lib/db';
import { checkRateLimit, getClientIp, recordRateLimitAttempt, resetRateLimit } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import { unwrapTransportBody } from '@/lib/transport';
import { verifyTurnstileToken } from '@/lib/turnstile';

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_BLOCK_MS = 5 * 60 * 1000;
const MAX_IP_ATTEMPTS = 15;
const MAX_EMAIL_ATTEMPTS = 7;

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const ipKey = `login:ip:${ip}`;

  const ipStatus = checkRateLimit(ipKey, MAX_IP_ATTEMPTS, LOGIN_WINDOW_MS);
  if (!ipStatus.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak percobaan login. Coba lagi dalam ${ipStatus.retryAfterSeconds} detik.`,
      },
      { status: 429, headers: { 'Retry-After': String(ipStatus.retryAfterSeconds) } }
    );
  }

  try {
    const body = unwrapTransportBody(await req.json());
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    const bodyRecord = body as Record<string, unknown>;
    const turnstileToken =
      typeof bodyRecord.turnstileToken === 'string'
        ? bodyRecord.turnstileToken
        : typeof bodyRecord['cf-turnstile-response'] === 'string'
        ? bodyRecord['cf-turnstile-response']
        : '';

    const turnstileCheck = await verifyTurnstileToken({
      token: turnstileToken,
      remoteIp: ip,
      expectedAction: 'login',
    });

    if (!turnstileCheck.ok) {
      recordRateLimitAttempt(ipKey, 'login_turnstile', MAX_IP_ATTEMPTS, LOGIN_WINDOW_MS, LOGIN_BLOCK_MS);
      await recordAuditLog({
        actorId: null,
        actorEmail: typeof bodyRecord.email === 'string' ? bodyRecord.email.slice(0, 120) : 'anonymous',
        actorName: 'Cloudflare Turnstile',
        category: 'security',
        action: 'auth.turnstile_failed',
        detail: `Verifikasi bot Turnstile gagal saat login (${(turnstileCheck.errorCodes || []).join(', ') || 'rejected'})`,
        ip,
      });
      return NextResponse.json(
        {
          error: turnstileCheck.error || 'Verifikasi keamanan Cloudflare Turnstile gagal.',
          turnstileReset: true,
        },
        { status: 403 }
      );
    }

    const rawEmail = typeof bodyRecord.email === 'string' ? bodyRecord.email : '';
    const email = validateEmail(rawEmail);
    const emailKey = `login:email:${email}`;

    const emailStatus = checkRateLimit(emailKey, MAX_EMAIL_ATTEMPTS, LOGIN_WINDOW_MS);
    if (!emailStatus.allowed) {
      return NextResponse.json(
        {
          error: `Akun dikunci sementara karena gagal login berulang. Coba lagi dalam ${emailStatus.retryAfterSeconds} detik.`,
          turnstileReset: true,
        },
        { status: 429, headers: { 'Retry-After': String(emailStatus.retryAfterSeconds) } }
      );
    }

    const password = typeof bodyRecord.password === 'string' ? bodyRecord.password : '';
    if (!password) {
      return NextResponse.json(
        { error: 'Password wajib diisi.', turnstileReset: true },
        { status: 400 }
      );
    }

    const user = getUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      recordRateLimitAttempt(ipKey, 'login', MAX_IP_ATTEMPTS, LOGIN_WINDOW_MS, LOGIN_BLOCK_MS);
      const nextEmailState = recordRateLimitAttempt(
        emailKey,
        'login',
        MAX_EMAIL_ATTEMPTS,
        LOGIN_WINDOW_MS,
        LOGIN_BLOCK_MS
      );

      await recordAuditLog({
        actorId: user?.id ?? null,
        actorEmail: email,
        actorName: user?.name || email,
        category: 'auth',
        action: 'auth.login_failed',
        detail: nextEmailState.allowed
          ? 'Percobaan login gagal (kredensial tidak cocok)'
          : 'Percobaan login gagal — akun dikunci sementara oleh rate limiter',
        ip,
      });

      if (!nextEmailState.allowed) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${nextEmailState.retryAfterSeconds} detik.`,
            turnstileReset: true,
          },
          { status: 429, headers: { 'Retry-After': String(nextEmailState.retryAfterSeconds) } }
        );
      }

      return NextResponse.json(
        { error: 'Email atau password salah.', turnstileReset: true },
        { status: 401 }
      );
    }

    if (user.suspended) {
      await recordAuditLog({
        actorId: user.id,
        actorEmail: user.email,
        actorName: user.name,
        category: 'auth',
        action: 'auth.login_suspended',
        detail: `Percobaan login ditolak (akun disuspend${user.suspendedReason ? `: ${user.suspendedReason}` : ''})`,
        ip,
      });
      return NextResponse.json(
        {
          error: `Akun Anda telah disuspend oleh administrator${
            user.suspendedReason ? `: ${user.suspendedReason}` : '.'
          }`,
          turnstileReset: true,
        },
        { status: 403 }
      );
    }

    resetRateLimit(ipKey);
    resetRateLimit(emailKey);
    await recordUserLoginTime(user.id);

    const token = signSessionToken(user);
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      category: 'auth',
      action: 'auth.login',
      detail: 'Masuk ke panel WanSpace dengan sesi terenkripsi',
      ip,
    });

    const res = NextResponse.json({
      user: toPublicUser({ ...user, lastLoginAt: new Date().toISOString() }),
      token,
    });
    attachSessionCookie(res, token, req);
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal masuk ke akun.';
    return NextResponse.json({ error: message, turnstileReset: true }, { status: 400 });
  }
}
