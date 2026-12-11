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
  | 'databases.manage'
  | 'backups.manage'
  | 'schedules.manage'
  | 'settings.manage'
  | 'users.manage'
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
  accessRole?: 'owner' | 'admin' | 'subuser';
  permissions?: ServerPermission[];
  ownerName?: string;
}

export interface ServerSubuser {
  id: string;
  serverId: string;
  userId: string;
  email: string;
  name: string;
  permissions: ServerPermission[];
  createdAt: string;
  updatedAt: string;
}

export interface ServerBackup {
  id: string;
  serverId: string;
  name: string;
  filename: string;
  sizeBytes: number;
  fileCount: number;
  sha256: string;
  locked: boolean;
  createdBy: string;
  createdAt: string;
}

export interface ServerDatabase {
  id: string;
  serverId: string;
  name: string;
  username: string;
  password: string;
  host: string;
  port: number;
  engine: 'sqlite';
  filename: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseTableInfo {
  name: string;
  rowCount: number;
  columns: { name: string; type: string; notnull: boolean; pk: boolean }[];
}

export interface DatabaseQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  changes: number;
  lastInsertRowid: number | null;
  durationMs: number;
  truncated: boolean;
}

export type ScheduleFrequency = 'every_15m' | 'hourly' | 'every_6h' | 'daily';

export type ScheduleActionType =
  | 'power_start'
  | 'power_stop'
  | 'power_restart'
  | 'backup'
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

export type ApiKeyScope =
  | 'servers:read'
  | 'servers:write'
  | 'files:write'
  | 'databases:write'
  | 'backups:write'
  | 'schedules:write';

export interface ApiKeyRecord {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  keyHash: string;
  keyType?: 'pltc' | 'cmnty';
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  keyType: 'pltc' | 'cmnty';
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  createdAt: string;
}

export type ApplicationApiResource = 'users' | 'servers' | 'nodes' | 'allocations';
export type ApplicationApiAccessLevel = 'none' | 'read' | 'write';
export type ApplicationApiPermissions = Record<ApplicationApiResource, ApplicationApiAccessLevel>;

export interface ApplicationApiKeyRecord {
  id: string;
  createdByUserId: string;
  memo: string;
  prefix: string;
  keyHash: string;
  permissions: ApplicationApiPermissions;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ApplicationApiKeySummary {
  id: string;
  createdByUserId: string;
  memo: string;
  prefix: string;
  permissions: ApplicationApiPermissions;
  lastUsedAt: string | null;
  createdAt: string;
}

export type AuditLogCategory =
  | 'auth'
  | 'power'
  | 'console'
  | 'files'
  | 'database'
  | 'backup'
  | 'schedule'
  | 'subuser'
  | 'settings'
  | 'security'
  | 'api'
  | 'admin';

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
