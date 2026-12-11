import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, toPublicUser } from '@/lib/auth';
import {
  createUserByAdmin,
  listAllServers,
  listAllUsers,
  recordAuditLog,
} from '@/lib/db';
import { requireApplicationAuth } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import { validateEmail } from '@/lib/security';
import type { UserRole } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = requireApplicationAuth(req, 'users', 'read');
  if (auth.error) return auth.error;

  const users = listAllUsers();
  const servers = listAllServers();
  const countMap = new Map<string, number>();
  for (const s of servers) {
    countMap.set(s.ownerId, (countMap.get(s.ownerId) || 0) + 1);
  }

  return NextResponse.json({
    object: 'list',
    data: users.map((u) => ({
      object: 'user',
      attributes: {
        ...toPublicUser(u),
        serverCount: countMap.get(u.id) || 0,
      },
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = requireApplicationAuth(req, 'users', 'write');
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const role: UserRole = body.role === 'admin' ? 'admin' : 'user';

    if (name.length < 2 || name.length > 60) {
      return NextResponse.json(
        { error: 'Nama user harus antara 2 hingga 60 karakter.' },
        { status: 400 }
      );
    }
    const email = validateEmail(rawEmail);
    if (!password || !password.trim() || password.length < 6 || password.length > 128) {
      return NextResponse.json(
        { error: 'Password minimal 6 karakter dan tidak boleh hanya spasi.' },
        { status: 400 }
      );
    }

    const created = await createUserByAdmin({
      name,
      email,
      passwordHash: hashPassword(password),
      role,
    });

    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'api',
      action: 'plta.user.create',
      detail: `Membuat user ${created.email} (role: ${created.role}) via Application API`,
      ip: getClientIp(req),
    });

    return NextResponse.json(
      {
        object: 'user',
        attributes: {
          ...toPublicUser(created),
          serverCount: 0,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat user via Application API.';
    const status = message.includes('terdaftar') ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
