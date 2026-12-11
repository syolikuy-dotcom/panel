import { NextRequest, NextResponse } from 'next/server';
import {
  extractApiKeyFromRequest,
  extractSessionFromRequest,
  getApiKeyPrefixKind,
  hashApiKeyToken,
  type SessionPayload,
} from './auth';
import {
  findApiKeyByHash,
  findApplicationApiKeyByHash,
  getEffectiveServerAccess,
  getServerById,
  getUserById,
  touchApiKeyLastUsed,
  touchApplicationApiKeyLastUsed,
} from './db';
import { satisfiesApplicationAccess } from './permissions';
import type {
  ApiKeyScope,
  ApplicationApiPermissions,
  ApplicationApiResource,
  ServerConfig,
  ServerPermission,
  UserRecord,
} from './types';

export interface AuthContext {
  session: SessionPayload;
  user: UserRecord;
  authMethod: 'session' | 'api_key';
  apiKeyId?: string;
  apiKeyScopes?: ApiKeyScope[];
}

export interface ApplicationAuthContext {
  session: SessionPayload;
  user: UserRecord;
  authMethod: 'session' | 'application_api_key';
  applicationPermissions?: ApplicationApiPermissions;
}

export function requireAuth(
  req: NextRequest,
  requiredScope?: ApiKeyScope | ApiKeyScope[]
):
  | (AuthContext & { error?: never })
  | { session?: never; user?: never; authMethod?: never; apiKeyScopes?: never; error: NextResponse } {
  const rawApiKey = extractApiKeyFromRequest(req);
  if (rawApiKey) {
    const kind = getApiKeyPrefixKind(rawApiKey);
    if (kind === 'plta') {
      return {
        error: NextResponse.json(
          {
            error:
              'Application API key (plta_) hanya dapat digunakan pada endpoint /api/application/*. Gunakan Client API key (pltc_) untuk akses endpoint klien.',
          },
          { status: 403 }
        ),
      };
    }

    const keyHash = hashApiKeyToken(rawApiKey);
    const keyRecord = findApiKeyByHash(keyHash);
    if (!keyRecord) {
      return {
        error: NextResponse.json(
          { error: 'Client API key tidak valid atau telah dicabut.' },
          { status: 401 }
        ),
      };
    }

    const user = getUserById(keyRecord.userId);
    if (!user) {
      return {
        error: NextResponse.json(
          { error: 'Akun pemilik API key tidak ditemukan.' },
          { status: 401 }
        ),
      };
    }

    if (user.suspended) {
      return {
        error: NextResponse.json(
          {
            error: `Akun ini sedang disuspend oleh administrator${
              user.suspendedReason ? `: ${user.suspendedReason}` : '.'
            }`,
          },
          { status: 403 }
        ),
      };
    }

    if (requiredScope) {
      const allowedScopes = Array.isArray(requiredScope) ? requiredScope : [requiredScope];
      const hasAnyScope = allowedScopes.some((sc) => keyRecord.scopes.includes(sc));
      if (!hasAnyScope) {
        return {
          error: NextResponse.json(
            {
              error: `Client API key ini memerlukan salah satu scope: ${allowedScopes.join(' atau ')}.`,
            },
            { status: 403 }
          ),
        };
      }
    }

    touchApiKeyLastUsed(keyRecord.id);

    const syntheticSession: SessionPayload = {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tokenVersion: user.tokenVersion ?? 1,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    return {
      session: syntheticSession,
      user,
      authMethod: 'api_key',
      apiKeyId: keyRecord.id,
      apiKeyScopes: keyRecord.scopes,
    };
  }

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
  | { session?: never; user?: never; authMethod?: never; apiKeyScopes?: never; error: NextResponse } {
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

export function requireApplicationAuth(
  req: NextRequest,
  resource: ApplicationApiResource,
  level: 'read' | 'write'
):
  | (ApplicationAuthContext & { error?: never })
  | {
      session?: never;
      user?: never;
      authMethod?: never;
      applicationPermissions?: never;
      error: NextResponse;
    } {
  const rawApiKey = extractApiKeyFromRequest(req);
  if (rawApiKey) {
    const kind = getApiKeyPrefixKind(rawApiKey);
    if (kind !== 'plta') {
      return {
        error: NextResponse.json(
          {
            error:
              'Endpoint /api/application/* memerlukan Application API key (plta_) milik administrator.',
          },
          { status: 403 }
        ),
      };
    }

    const keyHash = hashApiKeyToken(rawApiKey);
    const appKey = findApplicationApiKeyByHash(keyHash);
    if (!appKey) {
      return {
        error: NextResponse.json(
          { error: 'Application API key (plta_) tidak valid atau telah dicabut.' },
          { status: 401 }
        ),
      };
    }

    const creator = getUserById(appKey.createdByUserId);
    if (!creator || creator.role !== 'admin') {
      return {
        error: NextResponse.json(
          { error: 'Application API key ini tidak lagi memiliki otoritas administrator aktif.' },
          { status: 403 }
        ),
      };
    }

    if (creator.suspended) {
      return {
        error: NextResponse.json(
          { error: 'Akun administrator penerbit Application API key sedang disuspend.' },
          { status: 403 }
        ),
      };
    }

    if (!satisfiesApplicationAccess(appKey.permissions[resource], level)) {
      return {
        error: NextResponse.json(
          {
            error: `Application API key tidak memiliki izin "${level}" pada resource "${resource}".`,
          },
          { status: 403 }
        ),
      };
    }

    touchApplicationApiKeyLastUsed(appKey.id);

    const syntheticSession: SessionPayload = {
      userId: creator.id,
      email: creator.email,
      name: creator.name,
      role: creator.role,
      tokenVersion: creator.tokenVersion ?? 1,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    return {
      session: syntheticSession,
      user: creator,
      authMethod: 'application_api_key',
      applicationPermissions: appKey.permissions,
    };
  }

  const adminResult = requireAdmin(req);
  if (adminResult.error) {
    return { error: adminResult.error };
  }

  return {
    session: adminResult.session,
    user: adminResult.user,
    authMethod: 'session',
  };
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
  requiredApiScope?: ApiKeyScope | ApiKeyScope[],
  options?: { allowWhenSuspended?: boolean }
):
  | (AuthContext & {
      server: ServerConfig;
      accessRole: 'owner' | 'admin' | 'subuser';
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
  const authResult = requireAuth(req, requiredApiScope);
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
