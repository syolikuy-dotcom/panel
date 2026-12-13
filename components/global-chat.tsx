'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown,
  AtSign,
  Check,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Pencil,
  Search,
  Server,
  SmilePlus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { showConfirmDialog, showErrorToast, showSuccessToast } from '@/lib/alerts';
import { usePanel } from './panel-shell';
import { GlobalChatSkeleton } from './skeletons';
import {
  ZhIconChat,
  ZhIconOwnerBadge,
  ZhIconPin,
  ZhIconRefresh,
  ZhIconSend,
  ZhIconServer,
} from './zhaher-icons';
import {
  CHAT_REACTION_EMOJIS,
  type ChatMessageRecord,
  type ChatOnlineUser,
  type PublicUser,
  type ServerStatus,
} from '@/lib/types';

interface ChatSnapshotResponse {
  messages: ChatMessageRecord[];
  pinnedMessage: ChatMessageRecord | null;
  onlineUsers: ChatOnlineUser[];
  typingUsers: ChatOnlineUser[];
  currentUser: PublicUser;
}

const COMPOSER_QUICK_EMOJIS = ['👍', '❤️', '🔥', '🚀', '😂', '👀', '🎉', '💡'] as const;

const AVATAR_SWATCHES = [
  'bg-[rgb(var(--acc))] text-[var(--me-t)]',
  'bg-[var(--yellow)] text-[#241a00]',
  'bg-[var(--sky)] text-[#0b2438]',
  'bg-[var(--pink)] text-[#360c20]',
  'bg-[#ff9a4d] text-[#2b1400]',
] as const;

function getAvatarColorClass(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_SWATCHES[hash % AVATAR_SWATCHES.length];
}

function formatMessageTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function getDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function formatDayHeading(iso: string): string {
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return 'Riwayat';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate()
  ).getTime();
  const diffDays = Math.round((todayStart - targetStart) / (24 * 60 * 60 * 1000));

  if (diffDays === 0) return 'Hari ini';
  if (diffDays === 1) return 'Kemarin';

  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: target.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    }).format(target);
  } catch {
    return getDayKey(iso);
  }
}

function formatStatusLabel(status: ServerStatus): {
  label: string;
  tagClass: string;
} {
  switch (status) {
    case 'running':
      return { label: 'Aktif', tagClass: 'acc' };
    case 'starting':
    case 'installing':
      return { label: 'Memuat', tagClass: 'yellow' };
    case 'stopping':
      return { label: 'Berhenti', tagClass: 'yellow' };
    case 'error':
      return { label: 'Error', tagClass: 'red' };
    default:
      return { label: 'Mati', tagClass: 'card2' };
  }
}

function renderMessageWithMentions(
  text: string,
  isMe: boolean
): React.ReactNode[] {
  const parts = text.split(/(@[A-Za-z0-9_.\-]{1,32})/g);
  return parts.map((part, idx) => {
    if (part.startsWith('@') && part.length > 1) {
      return (
        <span
          key={`${idx}-${part}`}
          className={`font-bold underline decoration-2 underline-offset-2 rounded px-1 ${
            isMe
              ? 'bg-black/15 text-current'
              : 'bg-[rgb(var(--acc)/0.22)] text-[var(--text)]'
          }`}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export default function GlobalChatView() {
  const { user, servers, subscribeChatStream, clearUnreadChat } = usePanel();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [pinnedMessage, setPinnedMessage] = useState<ChatMessageRecord | null>(null);
  const [onlineUsers, setOnlineUsers] = useState<ChatOnlineUser[]>([]);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessageRecord | null>(null);
  const [attachServerId, setAttachServerId] = useState<string | null>(null);
  const [showAttachDrawer, setShowAttachDrawer] = useState(false);
  const [showEmojiDrawer, setShowEmojiDrawer] = useState(false);
  const [showMobileOnline, setShowMobileOnline] = useState(false);
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [messageSearch, setMessageSearch] = useState('');
  const [openReactionMessageId, setOpenReactionMessageId] = useState<string | null>(null);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [newSinceScrollCount, setNewSinceScrollCount] = useState(0);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [focusComposerTick, setFocusComposerTick] = useState(0);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const nearBottomRef = useRef(true);
  const isTypingSentRef = useRef(false);
  const typingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageNodeRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const sentinel = bottomSentinelRef.current;
    if (sentinel) {
      sentinel.scrollIntoView({ behavior, block: 'end' });
    } else if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
    nearBottomRef.current = true;
    setIsNearBottom(true);
    setNewSinceScrollCount(0);
  }, []);

  const sendTypingSignal = useCallback((isTyping: boolean) => {
    if (isTypingSentRef.current === isTyping) return;
    isTypingSentRef.current = isTyping;
    void apiFetch('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ action: 'typing', isTyping }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (focusComposerTick > 0) {
      textareaRef.current?.focus();
    }
  }, [focusComposerTick]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(112, Math.max(38, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    let mounted = true;

    void (async () => {
      clearUnreadChat();
      try {
        const res = await apiFetch<ChatSnapshotResponse>('/api/chat');
        if (!mounted) return;
        setMessages(Array.isArray(res.messages) ? res.messages : []);
        setPinnedMessage(res.pinnedMessage ?? null);
        setOnlineUsers(Array.isArray(res.onlineUsers) ? res.onlineUsers : []);
        setTimeout(() => {
          if (mounted) scrollToBottom('auto');
        }, 40);
      } catch (err) {
        if (mounted) {
          const msg = err instanceof Error ? err.message : 'Gagal memuat Global Chat.';
          void showErrorToast('Gagal Memuat Chat', msg);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
      if (typingIdleTimerRef.current) {
        clearTimeout(typingIdleTimerRef.current);
      }
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
      if (isTypingSentRef.current) {
        isTypingSentRef.current = false;
        void apiFetch('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ action: 'typing', isTyping: false }),
        }).catch(() => {});
      }
    };
  }, [clearUnreadChat, scrollToBottom]);

  useEffect(() => {
    const unsubscribe = subscribeChatStream((evt) => {
      if (evt.onlineUsers) {
        setOnlineUsers(evt.onlineUsers);
      }

      if (evt.type === 'message' && evt.message) {
        const incoming = evt.message;
        let wasInserted = false;
        setMessages((prev) => {
          if (prev.some((m) => m.id === incoming.id)) return prev;
          wasInserted = true;
          return [...prev, incoming].slice(-300);
        });
        clearUnreadChat();

        if (wasInserted || incoming.userId === user.id) {
          if (nearBottomRef.current || incoming.userId === user.id) {
            setTimeout(() => scrollToBottom('smooth'), 30);
          } else {
            setNewSinceScrollCount((n) => n + 1);
          }
        }
        return;
      }

      if (evt.type === 'update' && evt.message) {
        const updated = evt.message;
        setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        setPinnedMessage((prev) => (prev && prev.id === updated.id ? updated : prev));
        return;
      }

      if (evt.type === 'delete' && evt.messageId) {
        const removedId = evt.messageId;
        setMessages((prev) => prev.filter((m) => m.id !== removedId));
        setPinnedMessage((prev) => (prev && prev.id === removedId ? null : prev));
        return;
      }

      if (evt.type === 'pin') {
        setPinnedMessage(evt.pinnedMessage ?? null);
      }
    });

    return unsubscribe;
  }, [subscribeChatStream, clearUnreadChat, scrollToBottom, user.id]);

  const refreshChatSnapshot = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await apiFetch<ChatSnapshotResponse>('/api/chat');
      setMessages(Array.isArray(res.messages) ? res.messages : []);
      setPinnedMessage(res.pinnedMessage ?? null);
      setOnlineUsers(Array.isArray(res.onlineUsers) ? res.onlineUsers : []);
      clearUnreadChat();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menyegarkan chat.';
      void showErrorToast('Gagal Segarkan', msg);
    } finally {
      setRefreshing(false);
    }
  }, [clearUnreadChat]);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceToBottom < 96;
    nearBottomRef.current = near;
    setIsNearBottom(near);
    if (near) {
      setNewSinceScrollCount(0);
    }
  }, []);

  const jumpToMessage = useCallback((messageId: string) => {
    const node = messageNodeRefs.current[messageId];
    if (!node) {
      void showErrorToast('Pesan tidak berada di riwayat yang ditampilkan.');
      return;
    }
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMessageId(messageId);
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMessageId(null);
    }, 1800);
  }, []);

  const insertIntoDraft = useCallback((token: string) => {
    setDraft((prev) => {
      const needsLeadingSpace = prev.length > 0 && !/\s$/.test(prev);
      const next = `${prev}${needsLeadingSpace ? ' ' : ''}${token} `;
      return next.slice(0, 1500);
    });
    setFocusComposerTick((n) => n + 1);
  }, []);

  const handleDraftChange = useCallback(
    (value: string) => {
      setDraft(value.slice(0, 1500));
      const hasText = value.trim().length > 0;
      if (hasText) {
        sendTypingSignal(true);
        if (typingIdleTimerRef.current) {
          clearTimeout(typingIdleTimerRef.current);
        }
        typingIdleTimerRef.current = setTimeout(() => {
          sendTypingSignal(false);
        }, 2500);
      } else {
        if (typingIdleTimerRef.current) {
          clearTimeout(typingIdleTimerRef.current);
        }
        sendTypingSignal(false);
      }
    },
    [sendTypingSignal]
  );

  const attachedServer = useMemo(
    () => (attachServerId ? servers.find((s) => s.id === attachServerId) || null : null),
    [attachServerId, servers]
  );

  const handleSendMessage = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (sending) return;
      const clean = draft.trim();
      if (!clean && !attachServerId) return;

      setSending(true);
      if (typingIdleTimerRef.current) {
        clearTimeout(typingIdleTimerRef.current);
      }
      isTypingSentRef.current = false;

      try {
        const res = await apiFetch<{
          message: ChatMessageRecord;
          onlineUsers?: ChatOnlineUser[];
        }>('/api/chat', {
          method: 'POST',
          body: JSON.stringify({
            action: 'send',
            text: clean,
            replyToId: replyTo ? replyTo.id : null,
            attachServerId,
          }),
        });
        setMessages((prev) =>
          prev.some((m) => m.id === res.message.id)
            ? prev
            : [...prev, res.message].slice(-300)
        );
        if (res.onlineUsers) {
          setOnlineUsers(res.onlineUsers);
        }
        setDraft('');
        setReplyTo(null);
        setAttachServerId(null);
        setShowAttachDrawer(false);
        setShowEmojiDrawer(false);
        setFocusComposerTick((n) => n + 1);
        setTimeout(() => scrollToBottom('smooth'), 30);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal mengirim pesan.';
        void showErrorToast('Gagal Mengirim', msg);
      } finally {
        setSending(false);
      }
    },
    [attachServerId, draft, replyTo, scrollToBottom, sending]
  );

  const handleToggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      setOpenReactionMessageId(null);
      try {
        const res = await apiFetch<{ message: ChatMessageRecord }>('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ action: 'react', messageId, emoji }),
        });
        if (res.message) {
          setMessages((prev) => prev.map((m) => (m.id === res.message.id ? res.message : m)));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal memperbarui reaksi.';
        void showErrorToast('Gagal', msg);
      }
    },
    []
  );

  const handleStartEdit = useCallback((msg: ChatMessageRecord) => {
    setEditingMessageId(msg.id);
    setEditingText(msg.text);
    setOpenReactionMessageId(null);
  }, []);

  const handleSaveEdit = useCallback(
    async (messageId: string) => {
      const clean = editingText.trim();
      if (!clean || savingEdit) return;
      setSavingEdit(true);
      try {
        const res = await apiFetch<{ message: ChatMessageRecord }>('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ action: 'edit', messageId, text: clean }),
        });
        if (res.message) {
          setMessages((prev) => prev.map((m) => (m.id === res.message.id ? res.message : m)));
          setPinnedMessage((prev) =>
            prev && prev.id === res.message.id ? res.message : prev
          );
        }
        setEditingMessageId(null);
        setEditingText('');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menyimpan editan pesan.';
        void showErrorToast('Gagal Edit', msg);
      } finally {
        setSavingEdit(false);
      }
    },
    [editingText, savingEdit]
  );

  const handleDeleteMessage = useCallback(async (msg: ChatMessageRecord) => {
    const confirmed = await showConfirmDialog({
      title: 'Hapus Pesan?',
      text: `Pesan dari ${msg.userName} akan dihapus permanen dari Global Chat.`,
      confirmText: 'Hapus',
      destructive: true,
    });
    if (!confirmed) return;

    try {
      await apiFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', messageId: msg.id }),
      });
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setPinnedMessage((prev) => (prev && prev.id === msg.id ? null : prev));
      void showSuccessToast('Pesan dihapus');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Gagal menghapus pesan.';
      void showErrorToast('Gagal Menghapus', errMsg);
    }
  }, []);

  const handleTogglePin = useCallback(
    async (messageId: string | null) => {
      try {
        const res = await apiFetch<{ pinnedMessage: ChatMessageRecord | null }>('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ action: 'pin', messageId }),
        });
        setPinnedMessage(res.pinnedMessage ?? null);
        void showSuccessToast(
          res.pinnedMessage ? 'Pengumuman disematkan' : 'Sematan pengumuman dilepas'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal memperbarui sematan.';
        void showErrorToast('Gagal Sematkan', msg);
      }
    },
    []
  );

  const typingOthers = useMemo(
    () => onlineUsers.filter((u) => u.isTyping && u.userId !== user.id),
    [onlineUsers, user.id]
  );

  const filteredMessages = useMemo(() => {
    const q = messageSearch.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.text.toLowerCase().includes(q) ||
        m.userName.toLowerCase().includes(q) ||
        (m.attachment && m.attachment.serverName.toLowerCase().includes(q))
    );
  }, [messageSearch, messages]);

  const groupedMessages = useMemo(() => {
    const groups: { dayKey: string; heading: string; items: ChatMessageRecord[] }[] = [];
    for (const msg of filteredMessages) {
      const key = getDayKey(msg.createdAt);
      const lastGroup = groups[groups.length - 1];
      if (!lastGroup || lastGroup.dayKey !== key) {
        groups.push({
          dayKey: key,
          heading: formatDayHeading(msg.createdAt),
          items: [msg],
        });
      } else {
        lastGroup.items.push(msg);
      }
    }
    return groups;
  }, [filteredMessages]);

  if (loading) {
    return <GlobalChatSkeleton />;
  }

  return (
    <div className="space-y-4 zh-rise min-w-0">
      {/* Zhaher 3D Hero Header */}
      <section className="zh-hero !py-4 !px-4 sm:!px-5">
        <span className="hs a" aria-hidden="true" />
        <span className="hs b" aria-hidden="true" />
        <span className="hs c" aria-hidden="true" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <span className="zh-qi !w-11 !h-11 !rounded-[14px] bg-[#fffdf5] text-[#1b1b1b] shrink-0">
              <ZhIconChat className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-[19px] sm:text-[22px] font-bold tracking-[-0.03em] leading-tight">
                  Global Chat
                </h1>
                <span className="zh-tag !bg-[#fffdf5] !text-[#1b1b1b]">Live Room</span>
              </div>
              <p className="text-[12.5px] font-semibold opacity-85 truncate mt-0.5">
                Obrolan komunitas WanSpace real-time · Bagikan status server &amp; diskusi cepat
              </p>
            </div>
          </div>

          <div className="flex items-center flex-wrap gap-2 shrink-0">
            <div className="zh-hero-pill !py-1.5 !px-3 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--ok)] border border-[var(--ink)] shrink-0" />
              <div className="leading-none">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#5f5439]">
                  Online
                </div>
                <div className="text-[14px] font-bold font-mono tabular-nums mt-0.5">
                  {onlineUsers.length}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowSearchBar((v) => !v);
                if (showSearchBar) setMessageSearch('');
              }}
              aria-label="Cari pesan"
              title="Cari pesan"
              className={`zh-ib !w-10 !h-10 ${
                showSearchBar ? '!bg-[var(--yellow)] !text-[#241a00]' : ''
              }`}
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void refreshChatSnapshot()}
              disabled={refreshing}
              aria-label="Segarkan chat"
              title="Segarkan chat"
              className="zh-ib !w-10 !h-10"
            >
              <ZhIconRefresh className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </section>

      {/* Collapsible Message Search */}
      {showSearchBar && (
        <div className="zh-card-sm p-2.5 flex items-center gap-2">
          <div className="zh-search !h-9 flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
            <input
              type="search"
              aria-label="Cari di riwayat obrolan"
              value={messageSearch}
              onChange={(e) => setMessageSearch(e.target.value)}
              placeholder="Cari..."
              autoFocus
            />
            {messageSearch && (
              <button
                type="button"
                onClick={() => setMessageSearch('')}
                aria-label="Hapus pencarian"
                className="text-[var(--dim)] hover:text-[var(--text)] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <span className="zh-tag card2 font-mono tabular-nums shrink-0">
            {filteredMessages.length} hasil
          </span>
        </div>
      )}

      {/* Pinned Announcement Banner */}
      {pinnedMessage && (
        <div className="zh-warn justify-between items-center gap-3">
          <button
            type="button"
            onClick={() => jumpToMessage(pinnedMessage.id)}
            className="flex items-start gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
          >
            <span className="zh-qi !w-8 !h-8 !rounded-[10px] bg-[var(--yellow)] text-[#241a00] shrink-0 mt-0.5">
              <ZhIconPin className="w-4 h-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold">
                <span>Pengumuman</span>
                <span>·</span>
                <span className="truncate">{pinnedMessage.userName}</span>
                {pinnedMessage.userRole === 'admin' && (
                  <ZhIconOwnerBadge className="w-3.5 h-3.5 shrink-0" />
                )}
              </div>
              <p className="text-[13px] font-medium truncate mt-0.5">
                {pinnedMessage.text || '(Lampiran status server)'}
              </p>
            </div>
          </button>

          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => void handleTogglePin(null)}
              className="zh-btn sec xs shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>Lepas</span>
            </button>
          )}
        </div>
      )}

      {/* Main 2-Column Structured Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_272px] gap-4 items-stretch min-w-0">
        {/* Left: Chat Room Frame */}
        <section className="zh-card-lg overflow-hidden flex flex-col h-[calc(100dvh-19.5rem)] min-h-[380px] max-h-[660px] min-w-0 relative">
          {/* Room Bar + Mobile Online Toggle */}
          <div className="px-3.5 sm:px-4 py-2.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono font-bold text-[12.5px] text-[var(--text)] truncate">
                # global-komunitas
              </span>
              <span className="hidden sm:inline text-[11.5px] text-[var(--dim)] truncate">
                · Klik nama untuk mention
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowMobileOnline((v) => !v)}
              className="lg:hidden zh-chip !h-7 !px-2.5 !text-[11px] shrink-0"
            >
              <Users className="w-3 h-3 shrink-0" />
              <span className="tabular-nums">{onlineUsers.length} Online</span>
              {showMobileOnline ? (
                <ChevronUp className="w-3 h-3 shrink-0" />
              ) : (
                <ChevronDown className="w-3 h-3 shrink-0" />
              )}
            </button>
          </div>

          {/* Mobile Collapsible Online Strip */}
          {showMobileOnline && (
            <div className="lg:hidden px-3 py-2 bg-[var(--card)] border-b-[2px] border-[var(--ink)] flex items-center gap-1.5 overflow-x-auto zh-no-scrollbar shrink-0">
              {onlineUsers.length === 0 ? (
                <span className="text-[11.5px] text-[var(--dim)]">
                  Belum ada pengguna online.
                </span>
              ) : (
                onlineUsers.map((online) => {
                  const handleTag = online.name.replace(/\s+/g, '');
                  return (
                    <button
                      key={online.userId}
                      type="button"
                      onClick={() => {
                        insertIntoDraft(`@${handleTag}`);
                        setShowMobileOnline(false);
                      }}
                      className="zh-chip !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <span className="w-2 h-2 rounded-full bg-[var(--ok)] border border-[var(--ink)] shrink-0" />
                      <span className="max-w-[110px] truncate">{online.name}</span>
                      {online.role === 'admin' && (
                        <ZhIconOwnerBadge className="w-3 h-3 shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* Messages Scroll Feed with Subtle Zhaher Dot Texture */}
          <div
            ref={feedRef}
            onScroll={handleFeedScroll}
            style={{
              backgroundImage:
                'radial-gradient(rgb(var(--wpc) / 0.08) 1.2px, transparent 1.5px)',
              backgroundSize: '18px 18px',
            }}
            className="flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-5 py-4 space-y-4 bg-[var(--bg)] min-w-0"
          >
            {filteredMessages.length === 0 ? (
              <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center px-4">
                <span className="zh-qi !w-14 !h-14 !rounded-[18px] bg-[var(--yellow)] text-[#241a00] mb-3">
                  <ZhIconChat className="w-7 h-7" />
                </span>
                <h2 className="text-[15.5px] font-bold text-[var(--text)]">
                  {messageSearch.trim()
                    ? 'Tidak ada pesan yang cocok'
                    : 'Ruang Global Chat siap digunakan'}
                </h2>
                <p className="text-[12.5px] text-[var(--dim)] max-w-sm mt-1">
                  {messageSearch.trim()
                    ? 'Coba ubah kata kunci pencarian Anda atau bersihkan filter.'
                    : 'Sapa sesama pengguna, diskusikan konfigurasi runtime, atau bagikan kartu status server.'}
                </p>
              </div>
            ) : (
              groupedMessages.map((group) => (
                <div key={group.dayKey} className="space-y-2">
                  <div className="flex items-center justify-center my-2">
                    <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-[var(--card)] border-[2px] border-[var(--ink)] shadow-[var(--sh-s)] text-[var(--dim)]">
                      {group.heading}
                    </span>
                  </div>

                  {group.items.map((msg, idx) => {
                    const prevMsg = idx > 0 ? group.items[idx - 1] : null;
                    const isSameSenderBurst =
                      Boolean(prevMsg) &&
                      prevMsg!.userId === msg.userId &&
                      Date.parse(msg.createdAt) - Date.parse(prevMsg!.createdAt) < 180000;

                    const isMe = msg.userId === user.id;
                    const canEdit = isMe;
                    const canDelete = isMe || user.role === 'admin';
                    const isAdmin = user.role === 'admin';
                    const isPinned = pinnedMessage?.id === msg.id;
                    const isHighlighted = highlightedMessageId === msg.id;
                    const isEditing = editingMessageId === msg.id;
                    const reactionEntries = Object.entries(msg.reactions || {}).filter(
                      ([, users]) => Array.isArray(users) && users.length > 0
                    );

                    return (
                      <div
                        key={msg.id}
                        ref={(el) => {
                          messageNodeRefs.current[msg.id] = el;
                        }}
                        className={`flex items-end gap-2.5 zh-msg-enter min-w-0 ${
                          isMe ? 'justify-end' : 'justify-start'
                        } ${isSameSenderBurst ? 'pt-0.5' : 'pt-2.5'} ${
                          isHighlighted
                            ? 'rounded-[20px] ring-4 ring-[var(--yellow)] ring-offset-2 ring-offset-[var(--bg)] transition-shadow'
                            : ''
                        }`}
                      >
                        {!isMe && (
                          isSameSenderBurst ? (
                            <span className="w-8 shrink-0" aria-hidden="true" />
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                insertIntoDraft(`@${msg.userName.replace(/\s+/g, '')}`)
                              }
                              title={`Sebut ${msg.userName}`}
                              className={`w-8 h-8 rounded-full border-[2px] border-[var(--ink)] shadow-[var(--sh-s)] grid place-items-center text-xs font-bold shrink-0 cursor-pointer hover:-translate-y-0.5 transition-transform ${getAvatarColorClass(
                                msg.userId
                              )}`}
                            >
                              {msg.userName.slice(0, 1).toUpperCase()}
                            </button>
                          )
                        )}

                        <div
                          className={`max-w-[85%] sm:max-w-[74%] min-w-0 flex flex-col gap-1 ${
                            isMe ? 'items-end' : 'items-start'
                          }`}
                        >
                          {!isSameSenderBurst && (
                            <div
                              className={`flex items-center flex-wrap gap-1.5 px-1 text-[11.5px] ${
                                isMe ? 'flex-row-reverse' : 'flex-row'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  insertIntoDraft(`@${msg.userName.replace(/\s+/g, '')}`)
                                }
                                className="font-bold text-[var(--text)] hover:underline cursor-pointer"
                              >
                                {isMe ? `${msg.userName} (Anda)` : msg.userName}
                              </button>
                              {msg.userRole === 'admin' && (
                                <ZhIconOwnerBadge className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span className="text-[10.5px] font-mono tabular-nums text-[var(--mute)]">
                                {formatMessageTime(msg.createdAt)}
                              </span>
                              {isPinned && (
                                <span className="zh-tag !text-[9.5px] !py-0">Disematkan</span>
                              )}
                            </div>
                          )}

                          <div
                            className={`max-w-full min-w-0 px-3.5 py-2.5 text-[13.5px] sm:text-[14px] leading-relaxed ${
                              isMe ? 'zh-msg-me' : 'zh-msg-them'
                            }`}
                          >
                            {msg.replyTo && (
                              <button
                                type="button"
                                onClick={() => jumpToMessage(msg.replyTo!.id)}
                                className={`w-full text-left mb-2 px-2.5 py-1.5 rounded-[12px] border-[1.5px] border-[var(--ink)] text-[12px] cursor-pointer transition-opacity hover:opacity-90 ${
                                  isMe
                                    ? 'bg-black/15 text-current'
                                    : 'bg-[var(--card2)] text-[var(--text)]'
                                }`}
                              >
                                <div className="font-bold flex items-center gap-1 text-[11px]">
                                  <CornerUpLeft className="w-3 h-3 shrink-0" />
                                  <span className="truncate">{msg.replyTo.userName}</span>
                                </div>
                                <div className="truncate opacity-85 mt-0.5">
                                  {msg.replyTo.text || '(Lampiran server)'}
                                </div>
                              </button>
                            )}

                            {isEditing ? (
                              <div className="space-y-2 min-w-[200px] sm:min-w-[260px]">
                                <textarea
                                  value={editingText}
                                  onChange={(e) => setEditingText(e.target.value.slice(0, 1500))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !e.shiftKey) {
                                      e.preventDefault();
                                      void handleSaveEdit(msg.id);
                                    } else if (e.key === 'Escape') {
                                      setEditingMessageId(null);
                                    }
                                  }}
                                  rows={2}
                                  className="zh-inp !min-h-[60px] !text-[13px] !bg-[var(--card)] !text-[var(--text)] resize-none"
                                  autoFocus
                                />
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingMessageId(null)}
                                    className="zh-btn sec xs"
                                  >
                                    Batal
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingEdit || !editingText.trim()}
                                    onClick={() => void handleSaveEdit(msg.id)}
                                    className="zh-btn xs"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Simpan</span>
                                  </button>
                                </div>
                              </div>
                            ) : (
                              msg.text && (
                                <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                  {renderMessageWithMentions(msg.text, isMe)}
                                  {msg.editedAt && (
                                    <span className="ml-1.5 text-[10.5px] opacity-70 italic">
                                      (diedit)
                                    </span>
                                  )}
                                </div>
                              )
                            )}

                            {msg.attachment && (
                              <Link
                                href={`/server/${encodeURIComponent(msg.attachment.serverId)}`}
                                className={`mt-2 block p-2.5 rounded-[14px] border-[2px] border-[var(--ink)] transition-transform hover:-translate-y-0.5 ${
                                  isMe
                                    ? 'bg-[var(--card)] text-[var(--text)] shadow-[var(--sh-s)]'
                                    : 'bg-[var(--card2)] text-[var(--text)] shadow-[var(--sh-s)]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="zh-qi !w-7 !h-7 !rounded-[9px] bg-[var(--sky)] text-[#0b2438] shrink-0">
                                      <ZhIconServer className="w-3.5 h-3.5" />
                                    </span>
                                    <div className="min-w-0">
                                      <div className="text-[12.5px] font-bold truncate">
                                        {msg.attachment.serverName}
                                      </div>
                                      <div className="text-[11px] font-mono text-[var(--dim)] tabular-nums">
                                        {msg.attachment.runtime === 'python' ? 'Python' : 'Node.js'} · :{msg.attachment.port}
                                      </div>
                                    </div>
                                  </div>
                                  <span
                                    className={`zh-tag ${
                                      formatStatusLabel(msg.attachment.status).tagClass
                                    } shrink-0`}
                                  >
                                    {formatStatusLabel(msg.attachment.status).label}
                                  </span>
                                </div>
                              </Link>
                            )}
                          </div>

                          {/* Reactions + Action Row */}
                          <div
                            className={`flex flex-wrap items-center gap-1.5 px-0.5 ${
                              isMe ? 'justify-end' : 'justify-start'
                            }`}
                          >
                            {reactionEntries.map(([emoji, userIds]) => {
                              const reacted = userIds.includes(user.id);
                              return (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => void handleToggleReaction(msg.id, emoji)}
                                  className={`zh-chip !h-7 !px-2 !text-[11.5px] tabular-nums ${
                                    reacted ? 'on' : ''
                                  }`}
                                >
                                  <span>{emoji}</span>
                                  <span>{userIds.length}</span>
                                </button>
                              );
                            })}

                            <div className="relative flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setReplyTo(msg);
                                  setFocusComposerTick((n) => n + 1);
                                }}
                                title="Balas pesan"
                                aria-label="Balas pesan"
                                className="zh-ib !w-7 !h-7 !rounded-[9px]"
                              >
                                <CornerUpLeft className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  setOpenReactionMessageId((prev) =>
                                    prev === msg.id ? null : msg.id
                                  )
                                }
                                title="Tambah reaksi"
                                aria-label="Tambah reaksi"
                                className="zh-ib !w-7 !h-7 !rounded-[9px]"
                              >
                                <SmilePlus className="w-3.5 h-3.5" />
                              </button>

                              {canEdit && !isEditing && (
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(msg)}
                                  title="Edit pesan"
                                  aria-label="Edit pesan"
                                  className="zh-ib !w-7 !h-7 !rounded-[9px]"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => void handleTogglePin(isPinned ? null : msg.id)}
                                  title={isPinned ? 'Lepas sematan' : 'Sematkan pengumuman'}
                                  aria-label={isPinned ? 'Lepas sematan' : 'Sematkan pengumuman'}
                                  className={`zh-ib !w-7 !h-7 !rounded-[9px] ${
                                    isPinned ? '!bg-[var(--yellow)] !text-[#241a00]' : ''
                                  }`}
                                >
                                  <ZhIconPin className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {canDelete && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteMessage(msg)}
                                  title="Hapus pesan"
                                  aria-label="Hapus pesan"
                                  className="zh-ib !w-7 !h-7 !rounded-[9px] text-[var(--red)]"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {openReactionMessageId === msg.id && (
                                <div
                                  className={`absolute bottom-9 z-20 flex items-center gap-1 p-1.5 rounded-[14px] bg-[var(--card)] border-[2.5px] border-[var(--ink)] shadow-[var(--sh)] ${
                                    isMe ? 'right-0' : 'left-0'
                                  }`}
                                >
                                  {CHAT_REACTION_EMOJIS.map((emoji) => (
                                    <button
                                      key={emoji}
                                      type="button"
                                      onClick={() => void handleToggleReaction(msg.id, emoji)}
                                      className="w-7 h-7 rounded-[9px] grid place-items-center text-[15px] hover:bg-[var(--card2)] cursor-pointer transition-transform hover:scale-110"
                                    >
                                      {emoji}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
            <div ref={bottomSentinelRef} className="h-1" />
          </div>

          {/* Scroll-to-bottom Floating CTA */}
          {!isNearBottom && (
            <div className="absolute bottom-[96px] sm:bottom-[86px] right-4 z-20">
              <button
                type="button"
                onClick={() => scrollToBottom('smooth')}
                className="zh-btn yellow xs !shadow-[var(--sh)]"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>
                  {newSinceScrollCount > 0
                    ? `${newSinceScrollCount} pesan baru`
                    : 'Ke bawah'}
                </span>
              </button>
            </div>
          )}

          {/* Typing Indicator Strip */}
          {typingOthers.length > 0 && (
            <div className="px-4 py-1.5 bg-[var(--card2)] border-t-[2px] border-[var(--ink)] text-[11.5px] font-semibold text-[var(--dim)] flex items-center gap-2 shrink-0">
              <span className="inline-flex gap-0.5" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--acc))] animate-bounce" />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--acc))] animate-bounce"
                  style={{ animationDelay: '0.12s' }}
                />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--acc))] animate-bounce"
                  style={{ animationDelay: '0.24s' }}
                />
              </span>
              <span className="truncate">
                {typingOthers.length === 1
                  ? `${typingOthers[0].name} sedang mengetik...`
                  : `${typingOthers.map((u) => u.name).slice(0, 2).join(', ')}${
                      typingOthers.length > 2 ? ` +${typingOthers.length - 2}` : ''
                    } sedang mengetik...`}
              </span>
            </div>
          )}

          {/* Clean Tactile Composer Dock */}
          <form
            onSubmit={handleSendMessage}
            className="p-2.5 sm:p-3 bg-[var(--card2)] border-t-[2.5px] border-[var(--ink)] space-y-2 shrink-0"
          >
            {/* Reply or Server Attachment Preview */}
            {(replyTo || attachedServer) && (
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                {replyTo && (
                  <div className="flex items-center gap-2 px-2.5 py-1 rounded-[11px] bg-[var(--card)] border-[2px] border-[var(--ink)] text-[12px] max-w-full min-w-0">
                    <CornerUpLeft className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                    <span className="font-bold shrink-0">{replyTo.userName}:</span>
                    <span className="truncate max-w-[180px] sm:max-w-[280px] text-[var(--dim)]">
                      {replyTo.text || '(Lampiran server)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTo(null)}
                      aria-label="Batalkan balasan"
                      className="p-0.5 rounded hover:bg-[var(--card2)] cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {attachedServer && (
                  <div className="flex items-center gap-2 px-2.5 py-1 rounded-[11px] bg-[var(--sky)]/30 border-[2px] border-[var(--ink)] text-[12px] max-w-full min-w-0">
                    <Server className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-bold truncate">{attachedServer.name}</span>
                    <span className="font-mono text-[11px] text-[var(--dim)] shrink-0">
                      :{attachedServer.port}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAttachServerId(null)}
                      aria-label="Hapus lampiran server"
                      className="p-0.5 rounded hover:bg-[var(--card2)] cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Server Picker Drawer */}
            {showAttachDrawer && (
              <div className="p-2.5 rounded-[14px] bg-[var(--card)] border-[2px] border-[var(--ink)] space-y-2">
                <div className="flex items-center justify-between text-[11.5px] font-bold text-[var(--dim)]">
                  <span>Lampirkan Status Server</span>
                  <button
                    type="button"
                    onClick={() => setShowAttachDrawer(false)}
                    className="text-[var(--text)] hover:underline cursor-pointer"
                  >
                    Tutup
                  </button>
                </div>
                {servers.length === 0 ? (
                  <p className="text-[12px] text-[var(--dim)]">
                    Belum ada server tersedia untuk dilampirkan.
                  </p>
                ) : (
                  <div className="flex items-center gap-2 overflow-x-auto zh-no-scrollbar pb-0.5">
                    {servers.map((srv) => {
                      const selected = attachServerId === srv.id;
                      return (
                        <button
                          key={srv.id}
                          type="button"
                          onClick={() => {
                            setAttachServerId(selected ? null : srv.id);
                            setShowAttachDrawer(false);
                          }}
                          className={`zh-chip !h-8 !text-[12px] ${selected ? 'on' : ''}`}
                        >
                          <ZhIconServer className="w-3.5 h-3.5 shrink-0" />
                          <span className="max-w-[140px] truncate">{srv.name}</span>
                          <span className="font-mono text-[11px] opacity-80">:{srv.port}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Quick Emoji Drawer */}
            {showEmojiDrawer && (
              <div className="flex items-center gap-1.5 overflow-x-auto zh-no-scrollbar p-1.5 rounded-[14px] bg-[var(--card)] border-[2px] border-[var(--ink)]">
                {COMPOSER_QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => insertIntoDraft(emoji)}
                    className="w-8 h-8 rounded-[10px] grid place-items-center text-[17px] bg-[var(--card2)] border-[1.5px] border-[var(--ink)] hover:-translate-y-0.5 transition-transform cursor-pointer shrink-0"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}

            {/* Integrated Unified Composer Pill (zero placeholder text inside text field) */}
            <div className="flex items-end gap-1.5 p-1.5 rounded-[18px] bg-[var(--card)] border-[2.5px] border-[var(--ink)] shadow-[var(--sh-s)] focus-within:border-[rgb(var(--acc))] transition-colors">
              <div className="flex items-center gap-1 shrink-0 pb-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowEmojiDrawer((v) => !v);
                    setShowAttachDrawer(false);
                  }}
                  aria-label="Pilih emoji"
                  title="Sisipkan emoji"
                  className={`zh-ib !w-9 !h-9 !rounded-[11px] ${
                    showEmojiDrawer ? '!bg-[rgb(var(--acc))] !text-[var(--me-t)]' : ''
                  }`}
                >
                  <SmilePlus className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowAttachDrawer((v) => !v);
                    setShowEmojiDrawer(false);
                  }}
                  aria-label="Lampirkan server"
                  title="Lampirkan kartu status server"
                  className={`zh-ib !w-9 !h-9 !rounded-[11px] ${
                    showAttachDrawer || attachServerId
                      ? '!bg-[var(--sky)] !text-[#0b2438]'
                      : ''
                  }`}
                >
                  <Server className="w-4 h-4" />
                </button>
              </div>

              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                onBlur={() => sendTypingSignal(false)}
                rows={1}
                aria-label="Kolom tulis pesan Global Chat"
                placeholder=""
                className="flex-1 min-w-0 bg-transparent border-0 resize-none px-2 py-2 text-[14px] leading-snug text-[var(--text)] focus:outline-none focus-visible:!outline-none max-h-[112px] overflow-y-auto"
              />

              <button
                type="submit"
                disabled={sending || (!draft.trim() && !attachServerId)}
                className="zh-btn !min-h-[38px] !px-3.5 !rounded-[12px] shrink-0"
                aria-label="Kirim pesan"
              >
                <ZhIconSend className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">Kirim</span>
              </button>
            </div>

            {draft.length > 1100 && (
              <div className="flex justify-end px-1 text-[10.5px] font-mono tabular-nums text-[var(--dim)]">
                {draft.length}/1500
              </div>
            )}
          </form>
        </section>

        {/* Right Column (Desktop): Online Users & Quick Server Share */}
        <aside className="hidden lg:flex flex-col gap-4 min-w-0 h-[calc(100dvh-19.5rem)] min-h-[380px] max-h-[660px]">
          {/* Active Online Users Card */}
          <div className="zh-card p-3.5 flex flex-col gap-3 flex-1 min-h-0">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b-[2px] border-dashed border-[rgb(var(--wpc)/0.16)]">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-4 h-4 text-[var(--ok)] shrink-0" />
                <h2 className="text-[13px] font-bold text-[var(--text)] truncate">
                  Pengguna Online
                </h2>
              </div>
              <span className="zh-tag acc tabular-nums shrink-0">
                {onlineUsers.length}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
              {onlineUsers.length === 0 ? (
                <p className="text-[12px] text-[var(--dim)] py-2">
                  Memuat daftar pengguna aktif...
                </p>
              ) : (
                onlineUsers.map((online) => {
                  const handleTag = online.name.replace(/\s+/g, '');
                  return (
                    <button
                      key={online.userId}
                      type="button"
                      onClick={() => insertIntoDraft(`@${handleTag}`)}
                      title={`Sebut @${handleTag}`}
                      className="w-full px-2.5 py-2 rounded-[13px] bg-[var(--card2)] border-[2px] border-[var(--ink)] shadow-[var(--sh-s)] hover:-translate-y-0.5 transition-transform flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-full border-[1.5px] border-[var(--ink)] grid place-items-center text-[11px] font-bold shrink-0 ${getAvatarColorClass(
                            online.userId
                          )}`}
                        >
                          {online.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-bold text-[var(--text)] flex items-center gap-1 truncate">
                            <span className="truncate">{online.name}</span>
                            {online.role === 'admin' && (
                              <ZhIconOwnerBadge className="w-3.5 h-3.5 shrink-0" />
                            )}
                          </div>
                          <div className="text-[10.5px] text-[var(--dim)] font-mono truncate">
                            {online.isTyping ? 'sedang mengetik...' : `@${handleTag}`}
                          </div>
                        </div>
                      </div>
                      <AtSign className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Quick Server Status Share Card */}
          <div className="zh-card p-3.5 space-y-2.5 shrink-0">
            <div className="flex items-center justify-between gap-2 pb-2 border-b-[2px] border-dashed border-[rgb(var(--wpc)/0.16)]">
              <div className="flex items-center gap-2 min-w-0">
                <ZhIconServer className="w-4 h-4 text-[var(--blue)] shrink-0" />
                <h2 className="text-[13px] font-bold text-[var(--text)] truncate">
                  Bagikan Server
                </h2>
              </div>
              <span className="zh-tag card2 tabular-nums shrink-0">{servers.length}</span>
            </div>

            {servers.length === 0 ? (
              <p className="text-[12px] text-[var(--dim)]">
                Belum ada server yang bisa dilampirkan.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[175px] overflow-y-auto pr-0.5">
                {servers.slice(0, 6).map((srv) => {
                  const selected = attachServerId === srv.id;
                  const statusMeta = formatStatusLabel(srv.metrics.status);
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => {
                        setAttachServerId(selected ? null : srv.id);
                        setFocusComposerTick((n) => n + 1);
                      }}
                      className={`w-full px-2.5 py-2 rounded-[12px] border-[2px] border-[var(--ink)] flex items-center justify-between gap-2 text-left transition-all cursor-pointer ${
                        selected
                          ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] shadow-[var(--sh-s)]'
                          : 'bg-[var(--card2)] text-[var(--text)] hover:bg-[var(--card3)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-bold truncate">{srv.name}</div>
                        <div className="text-[10.5px] font-mono opacity-80 tabular-nums">
                          {srv.runtime === 'python' ? 'Python' : 'Node.js'} · :{srv.port}
                        </div>
                      </div>
                      <span className={`zh-tag ${statusMeta.tagClass} !text-[9.5px] shrink-0`}>
                        {selected ? 'Dipilih' : statusMeta.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
