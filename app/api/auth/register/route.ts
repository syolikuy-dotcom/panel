import { NextRequest, NextResponse } from 'next/server';
import { attachSessionCookie, hashPassword, signSessionToken, toPublicUser } from '@/lib/auth';
import { createUser, recordAuditLog } from '@/lib/db';
import { checkRateLimit, getClientIp, recordRateLimitAttempt } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import { unwrapTransportBody } from '@/lib/transport';
import { verifyTurnstileToken } from '@/lib/turnstile';

const REGISTER_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_BLOCK_MS = 10 * 60 * 1000;
const MAX_REGISTER_ATTEMPTS = 8;

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const ipKey = `register:ip:${ip}`;
  const limit = checkRateLimit(ipKey, MAX_REGISTER_ATTEMPTS, REGISTER_WINDOW_MS);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak pendaftaran dari jaringan ini. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } }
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
      expectedAction: 'register',
    });

    if (!turnstileCheck.ok) {
      recordRateLimitAttempt(
        ipKey,
        'register_turnstile',
        MAX_REGISTER_ATTEMPTS,
        REGISTER_WINDOW_MS,
        REGISTER_BLOCK_MS
      );
      await recordAuditLog({
        actorId: null,
        actorEmail: typeof bodyRecord.email === 'string' ? bodyRecord.email.slice(0, 120) : 'anonymous',
        actorName: 'Cloudflare Turnstile',
        category: 'security',
        action: 'auth.turnstile_failed',
        detail: `Verifikasi bot Turnstile gagal saat pendaftaran (${(turnstileCheck.errorCodes || []).join(', ') || 'rejected'})`,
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

    const name = typeof bodyRecord.name === 'string' ? bodyRecord.name.trim() : '';
    if (name.length < 2 || name.length > 60) {
      return NextResponse.json(
        { error: 'Nama lengkap harus antara 2 hingga 60 karakter.', turnstileReset: true },
        { status: 400 }
      );
    }

    const email = validateEmail(typeof bodyRecord.email === 'string' ? bodyRecord.email : '');
    const password = typeof bodyRecord.password === 'string' ? bodyRecord.password : '';
    if (password.length < 6 || password.length > 128) {
      return NextResponse.json(
        { error: 'Password minimal 6 karakter.', turnstileReset: true },
        { status: 400 }
      );
    }

    recordRateLimitAttempt(
      ipKey,
      'register',
      MAX_REGISTER_ATTEMPTS,
      REGISTER_WINDOW_MS,
      REGISTER_BLOCK_MS
    );

    const passwordHash = hashPassword(password);
    const user = await createUser({ name, email, passwordHash });
    const token = signSessionToken(user);

    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      category: 'auth',
      action: 'auth.register',
      detail: `Mendaftarkan akun WanSpace baru (${user.role})`,
      ip,
    });

    const res = NextResponse.json(
      {
        user: toPublicUser(user),
        token,
      },
      { status: 201 }
    );
    attachSessionCookie(res, token, req);
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mendaftarkan akun.';
    const status = message.includes('terdaftar') ? 409 : 400;
    return NextResponse.json({ error: message, turnstileReset: true }, { status });
  }
}
