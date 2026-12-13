export type ServerRuntime = 'nodejs' | 'python';

export type ServerStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'installing'
  | 'error';

export type UserRole = 'admin' | 'user';

export type ServerPermission =
  | 'console.read'
  | 'console.write'
  | 'power.control'
  | 'files.read'
  | 'files.write'
  | 'schedules.manage'
  | 'settings.manage'
  | 'activity.read';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  tokenVersion?: number;
  suspended?: boolean;
  suspendedReason?: string | null;
  suspendedAt?: string | null;
  lastLoginAt?: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  tokenVersion?: number;
  suspended?: boolean;
  suspendedReason?: string | null;
  suspendedAt?: string | null;
  lastLoginAt?: string;
  createdAt: string;
}

export interface ServerConfig {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  runtime: ServerRuntime;
  startupCommand: string;
  port: number;
  memoryLimitMb: number;
  cpuLimitPercent: number;
  autoRestart: boolean;
  suspended?: boolean;
  suspendedReason?: string | null;
  suspendedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerRuntimeMetrics {
  status: ServerStatus;
  pid: number | null;
  cpuPercent: number;
  memoryMb: number;
  networkRxBytesPerSec: number;
  networkTxBytesPerSec: number;
  uptimeSeconds: number;
  exitCode: number | null;
  startedAt: string | null;
  awaitingInput: boolean;
}

export interface ServerWithMetrics extends ServerConfig {
  metrics: ServerRuntimeMetrics;
  accessRole?: 'owner' | 'admin';
  permissions?: ServerPermission[];
  ownerName?: string;
}

export type ScheduleFrequency = 'every_15m' | 'hourly' | 'every_6h' | 'daily';

export type ScheduleActionType =
  | 'power_start'
  | 'power_stop'
  | 'power_restart'
  | 'console_command';

export interface ServerSchedule {
  id: string;
  serverId: string;
  name: string;
  frequency: ScheduleFrequency;
  timeOfDay?: string;
  action: ScheduleActionType;
  payload?: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastRunStatus: 'success' | 'error' | null;
  lastRunMessage: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export type AuditLogCategory =
  | 'auth'
  | 'power'
  | 'console'
  | 'files'
  | 'schedule'
  | 'settings'
  | 'security'
  | 'admin'
  | 'chat';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  serverId: string | null;
  serverName?: string;
  actorId: string | null;
  actorEmail: string;
  actorName: string;
  category: AuditLogCategory;
  action: string;
  detail: string;
  ip: string;
}

export interface ConsoleLine {
  id: string;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system' | 'stdin';
  text: string;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  updatedAt: string;
}

export interface HostInfo {
  hostname: string;
  platform: string;
  osDistro: string;
  kernel: string;
  arch: string;
  primaryIp: string | null;
  cpuModel: string;
  cpuCores: number;
  hostCpuPercent: number;
  loadAvg: [number, number, number];
  totalMemoryMb: number;
  freeMemoryMb: number;
  usedMemoryMb: number;
  swapTotalMb: number;
  swapUsedMb: number;
  swapFreeMb: number;
  diskTotalGb: number;
  diskUsedGb: number;
  diskFreeGb: number;
  allocatedMemoryMb: number;
  allocatedCpuPercent: number;
  totalAllocatedMemoryMb: number;
  totalAllocatedCpuPercent: number;
  panelMemoryUsedMb: number;
  panelCpuPercent: number;
  availableMemoryMb: number;
  availableCpuPercent: number;
  uptimeSeconds: number;
  nodeVersion: string;
  npmVersion: string | null;
  pythonVersion: string | null;
  pipVersion: string | null;
  activeServersCount: number;
  totalServersCount: number;
}

export interface AdminUserSummary extends PublicUser {
  serverCount: number;
}

export interface AdminServerSummary extends ServerWithMetrics {
  ownerName: string;
  ownerEmail: string;
  abuseStrikes?: number;
}

export const CHAT_REACTION_EMOJIS = ['👍', '❤️', '🔥', '🚀', '😂', '👀'] as const;
export type ChatReactionEmoji = (typeof CHAT_REACTION_EMOJIS)[number];

export interface ChatServerAttachment {
  serverId: string;
  serverName: string;
  runtime: ServerRuntime;
  status: ServerStatus;
  port: number;
}

export interface ChatMessageReplyPreview {
  id: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
}

export interface ChatMessageRecord {
  id: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  replyTo?: ChatMessageReplyPreview | null;
  attachment?: ChatServerAttachment | null;
  reactions: Record<string, string[]>;
  editedAt?: string | null;
  createdAt: string;
}

export interface ChatOnlineUser {
  userId: string;
  name: string;
  role: UserRole;
  isTyping: boolean;
  lastSeenAt: number;
}
