import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { toPublicUser } from '@/lib/auth';
import {
  listOnlineChatUsers,
  refreshChatPresence,
  setChatTyping,
} from '@/lib/chat-presence';
import {
  createChatMessage,
  deleteChatMessage,
  editChatMessage,
  getChatMessageById,
  getEffectiveServerAccess,
  getServerById,
  listChatMessages,
  recordAuditLog,
  setChatPinnedMessage,
  toggleChatReaction,
} from '@/lib/db';
import { requireAuth } from '@/lib/guards';
import { getServerMetrics } from '@/lib/processes';
import {
  checkRateLimit,
  getClientIp,
  recordRateLimitAttempt,
} from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';
import {
  CHAT_REACTION_EMOJIS,
  type ChatMessageReplyPreview,
  type ChatServerAttachment,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

const reactionEnum = z.enum(CHAT_REACTION_EMOJIS);

const sendSchema = z.object({
  action: z.literal('send'),
  text: z.string().trim().max(1500, 'Pesan maksimal 1500 karakter.'),
  replyToId: z.string().trim().max(48).optional().nullable(),
  attachServerId: z.string().trim().max(48).optional().nullable(),
});

const reactSchema = z.object({
  action: z.literal('react'),
  messageId: z.string().trim().min(1),
  emoji: reactionEnum,
});

const editSchema = z.object({
  action: z.literal('edit'),
  messageId: z.string().trim().min(1),
  text: z.string().trim().min(1, 'Pesan tidak boleh kosong.').max(1500),
});

const deleteSchema = z.object({
  action: z.literal('delete'),
  messageId: z.string().trim().min(1),
});

const pinSchema = z.object({
  action: z.literal('pin'),
  messageId: z.string().trim().max(48).nullable(),
});

const typingSchema = z.object({
  action: z.literal('typing'),
  isTyping: z.boolean(),
});

const postChatSchema = z.discriminatedUnion('action', [
  sendSchema,
  reactSchema,
  editSchema,
  deleteSchema,
  pinSchema,
  typingSchema,
]);

export async function GET(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  const onlineUsers = refreshChatPresence({
    id: auth.user.id,
    name: auth.user.name,
    role: auth.user.role,
  });

  const { messages, pinnedMessage } = listChatMessages(160);
  const typingUsers = onlineUsers.filter(
    (u) => u.isTyping && u.userId !== auth.user.id
  );

  return NextResponse.json({
    messages,
    pinnedMessage,
    onlineUsers,
    typingUsers,
    currentUser: toPublicUser(auth.user),
  });
}

export async function POST(req: NextRequest) {
  const auth = requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = postChatSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Aksi chat tidak valid.' },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const userActor = {
      id: auth.user.id,
      name: auth.user.name,
      role: auth.user.role,
    };

    if (data.action === 'typing') {
      const onlineUsers = setChatTyping(userActor, data.isTyping);
      return NextResponse.json({ ok: true, onlineUsers });
    }

    const limitKey = `chat:${auth.user.id}`;
    const limitStatus = checkRateLimit(limitKey, 24, 30 * 1000);
    if (!limitStatus.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu cepat mengirim aksi chat. Tunggu ${limitStatus.retryAfterSeconds} detik.`,
        },
        { status: 429, headers: { 'Retry-After': String(limitStatus.retryAfterSeconds) } }
      );
    }
    recordRateLimitAttempt(limitKey, 'chat', 24, 30 * 1000, 30 * 1000);

    if (data.action === 'send') {
      const cleanText = data.text.trim();
      if (!cleanText && !data.attachServerId) {
        return NextResponse.json(
          { error: 'Tulis pesan atau lampirkan kartu server.' },
          { status: 400 }
        );
      }

      let replyTo: ChatMessageReplyPreview | null = null;
      if (data.replyToId) {
        const target = getChatMessageById(data.replyToId);
        if (target) {
          replyTo = {
            id: target.id,
            userId: target.userId,
            userName: target.userName,
            userRole: target.userRole,
            text: target.text.slice(0, 140),
          };
        }
      }

      let attachment: ChatServerAttachment | null = null;
      if (data.attachServerId) {
        const srv = getServerById(data.attachServerId);
        if (!srv) {
          return NextResponse.json(
            { error: 'Server yang dilampirkan tidak ditemukan.' },
            { status: 404 }
          );
        }
        const eff = getEffectiveServerAccess(auth.user, srv);
        if (!eff.allowed) {
          return NextResponse.json(
            { error: 'Anda tidak memiliki akses ke server tersebut.' },
            { status: 403 }
          );
        }
        const metrics = getServerMetrics(srv.id);
        attachment = {
          serverId: srv.id,
          serverName: srv.name,
          runtime: srv.runtime,
          status: metrics.status,
          port: srv.port,
        };
      }

      setChatTyping(userActor, false);
      const message = await createChatMessage({
        userId: auth.user.id,
        userName: auth.user.name,
        userRole: auth.user.role,
        text: cleanText,
        replyTo,
        attachment,
      });

      return NextResponse.json(
        {
          message,
          onlineUsers: listOnlineChatUsers(),
        },
        { status: 201 }
      );
    }

    if (data.action === 'react') {
      const updated = await toggleChatReaction(
        data.messageId,
        data.emoji,
        auth.user.id
      );
      if (!updated) {
        return NextResponse.json(
          { error: 'Pesan tidak ditemukan.' },
          { status: 404 }
        );
      }
      return NextResponse.json({ message: updated });
    }

    if (data.action === 'edit') {
      const existing = getChatMessageById(data.messageId);
      if (!existing) {
        return NextResponse.json(
          { error: 'Pesan tidak ditemukan.' },
          { status: 404 }
        );
      }
      if (existing.userId !== auth.user.id) {
        return NextResponse.json(
          { error: 'Anda hanya dapat mengedit pesan milik sendiri.' },
          { status: 403 }
        );
      }
      const updated = await editChatMessage(data.messageId, data.text.trim());
      return NextResponse.json({ message: updated });
    }

    if (data.action === 'delete') {
      const existing = getChatMessageById(data.messageId);
      if (!existing) {
        return NextResponse.json(
          { error: 'Pesan tidak ditemukan.' },
          { status: 404 }
        );
      }
      const isAuthor = existing.userId === auth.user.id;
      const isAdmin = auth.user.role === 'admin';
      if (!isAuthor && !isAdmin) {
        return NextResponse.json(
          { error: 'Anda tidak memiliki izin untuk menghapus pesan ini.' },
          { status: 403 }
        );
      }
      const removed = await deleteChatMessage(data.messageId);
      if (!isAuthor && isAdmin && removed) {
        await recordAuditLog({
          actorId: auth.user.id,
          actorEmail: auth.user.email,
          actorName: auth.user.name,
          category: 'chat',
          action: 'chat.moderate_delete',
          detail: `Menghapus pesan Global Chat dari ${removed.userName}`,
          ip: getClientIp(req),
        });
      }
      return NextResponse.json({ ok: true });
    }

    if (auth.user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Hanya administrator yang dapat menyematkan pengumuman Global Chat.' },
        { status: 403 }
      );
    }

    const pinned = await setChatPinnedMessage(data.messageId || null);
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorName: auth.user.name,
      category: 'chat',
      action: pinned ? 'chat.pin' : 'chat.unpin',
      detail: pinned
        ? `Menyematkan pengumuman dari ${pinned.userName}`
        : 'Melepas sematan pengumuman Global Chat',
      ip: getClientIp(req),
    });

    return NextResponse.json({ pinnedMessage: pinned });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses pesan chat.';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
