import { EventEmitter } from 'node:events';
import type { ChatMessageRecord, ChatOnlineUser } from './types';

const globalForRealtime = globalThis as unknown as {
  __cmntyRealtimeBus?: EventEmitter;
};

function getRealtimeBus(): EventEmitter {
  if (!globalForRealtime.__cmntyRealtimeBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(300);
    globalForRealtime.__cmntyRealtimeBus = emitter;
  }
  return globalForRealtime.__cmntyRealtimeBus;
}

export function emitWorkspaceChanged(reason = 'update'): void {
  getRealtimeBus().emit('workspace:changed', reason);
}

export function subscribeWorkspaceEvents(listener: (reason: string) => void): () => void {
  const bus = getRealtimeBus();
  bus.on('workspace:changed', listener);
  return () => {
    bus.off('workspace:changed', listener);
  };
}

export function emitFilesChanged(serverId: string): void {
  getRealtimeBus().emit('files:changed', serverId);
}

export function subscribeFilesChanged(listener: (serverId: string) => void): () => void {
  const bus = getRealtimeBus();
  bus.on('files:changed', listener);
  return () => {
    bus.off('files:changed', listener);
  };
}

export interface DomainChangeDetail {
  scope: 'server' | 'security' | 'admin';
  serverId?: string;
  domain: string;
}

export function emitDomainChanged(detail: DomainChangeDetail): void {
  getRealtimeBus().emit('domain:changed', detail);
}

export function subscribeDomainChanged(
  listener: (detail: DomainChangeDetail) => void
): () => void {
  const bus = getRealtimeBus();
  bus.on('domain:changed', listener);
  return () => {
    bus.off('domain:changed', listener);
  };
}

export interface ChatRealtimeEvent {
  type: 'message' | 'update' | 'delete' | 'pin' | 'presence';
  message?: ChatMessageRecord;
  messageId?: string;
  pinnedMessage?: ChatMessageRecord | null;
  onlineUsers?: ChatOnlineUser[];
}

export function emitChatEvent(event: ChatRealtimeEvent): void {
  getRealtimeBus().emit('chat:event', event);
}

export function subscribeChatEvents(
  listener: (event: ChatRealtimeEvent) => void
): () => void {
  const bus = getRealtimeBus();
  bus.on('chat:event', listener);
  return () => {
    bus.off('chat:event', listener);
  };
}
