import { NextRequest, NextResponse } from 'next/server';
import { extractSessionFromRequest, type SessionPayload } from './auth';
import { getEffectiveServerAccess, getServerById, getUserById } from './db';
import type { ServerConfig, ServerPermission, UserRecord } from './types';

export interface AuthContext {
  session: SessionPayload;
  user: UserRecord;
  authMethod: 'session';
}

export function requireAuth(
  req: NextRequest
):
  | (AuthContext & { error?: never })
  | { session?: never; user?: never; authMethod?: never; error: NextResponse } {
  const session = extractSessionFromRequest(req);
  if (!session) {
    return {
      error: NextResponse.json(
        { error: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.' },
        { status: 401 }
      ),
    };
  }

  const user = getUserById(session.userId);
  if (!user) {
    return {
      error: NextResponse.json(
        { error: 'Akun tidak ditemukan atau telah dihapus.' },
        { status: 401 }
      ),
    };
  }

  if (user.suspended) {
    return {
      error: NextResponse.json(
        {
          error: `Akun Anda telah disuspend oleh administrator${
            user.suspendedReason ? `: ${user.suspendedReason}` : '.'
          }`,
        },
        { status: 403 }
      ),
    };
  }

  const currentVersion = user.tokenVersion ?? 1;
  const tokenVersion = session.tokenVersion ?? 1;
  if (tokenVersion !== currentVersion) {
    return {
      error: NextResponse.json(
        { error: 'Sesi telah dicabut karena perubahan keamanan. Silakan masuk kembali.' },
        { status: 401 }
      ),
    };
  }

  return { session, user, authMethod: 'session' };
}

export function requireAdmin(
  req: NextRequest
):
  | (AuthContext & { error?: never })
  | { session?: never; user?: never; authMethod?: never; error: NextResponse } {
  const authResult = requireAuth(req);
  if (authResult.error) {
    return { error: authResult.error };
  }

  if (authResult.user.role !== 'admin') {
    return {
      error: NextResponse.json(
        { error: 'Akses ditolak. Fitur ini khusus administrator.' },
        { status: 403 }
      ),
    };
  }

  return authResult;
}

export function ensureServerNotSuspended(server: ServerConfig): NextResponse | null {
  if (!server.suspended) return null;
  return NextResponse.json(
    {
      error: `Server "${server.name}" sedang disuspend oleh administrator${
        server.suspendedReason ? `: ${server.suspendedReason}` : '.'
      }`,
      code: 'SERVER_SUSPENDED',
    },
    { status: 403 }
  );
}

export function requireServerAccess(
  req: NextRequest,
  serverId: string,
  requiredPermission?: ServerPermission,
  options?: { allowWhenSuspended?: boolean }
):
  | (AuthContext & {
      server: ServerConfig;
      accessRole: 'owner' | 'admin';
      permissions: ServerPermission[];
      error?: never;
    })
  | {
      session?: never;
      user?: never;
      server?: never;
      accessRole?: never;
      permissions?: never;
      error: NextResponse;
    } {
  const authResult = requireAuth(req);
  if (authResult.error) {
    return { error: authResult.error };
  }

  const server = getServerById(serverId);
  if (!server) {
    return {
      error: NextResponse.json({ error: 'Server tidak ditemukan.' }, { status: 404 }),
    };
  }

  const effective = getEffectiveServerAccess(authResult.user, server);
  if (!effective.allowed) {
    return {
      error: NextResponse.json(
        { error: 'Anda tidak memiliki izin untuk mengakses server ini.' },
        { status: 403 }
      ),
    };
  }

  if (requiredPermission && !effective.permissions.includes(requiredPermission)) {
    return {
      error: NextResponse.json(
        { error: `Akses ditolak. Diperlukan izin "${requiredPermission}".` },
        { status: 403 }
      ),
    };
  }

  if (options?.allowWhenSuspended === false) {
    const suspendedErr = ensureServerNotSuspended(server);
    if (suspendedErr) {
      return { error: suspendedErr };
    }
  }

  return {
    ...authResult,
    server,
    accessRole: effective.accessRole,
    permissions: effective.permissions,
  };
}
