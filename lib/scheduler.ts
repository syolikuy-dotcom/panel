import { createServerBackup } from './backups';
import {
  getServerById,
  getServerScheduleById,
  listAllSchedules,
  recordAuditLog,
  updateServerScheduleRecord,
} from './db';
import {
  restartServerProcess,
  sendCommandToServer,
  startServerProcess,
  stopServerProcess,
} from './processes';
import type { ScheduleActionType, ScheduleFrequency, ServerSchedule } from './types';

const globalForScheduler = globalThis as unknown as {
  __cmntySchedulerTimer?: ReturnType<typeof setInterval>;
  __cmntySchedulerRunningIds?: Set<string>;
};

export function computeNextRunIso(
  frequency: ScheduleFrequency,
  timeOfDay?: string,
  fromDate = new Date()
): string {
  const next = new Date(fromDate.getTime());

  if (frequency === 'every_15m') {
    next.setMinutes(next.getMinutes() + 15, 0, 0);
    return next.toISOString();
  }
  if (frequency === 'hourly') {
    next.setHours(next.getHours() + 1, 0, 0, 0);
    return next.toISOString();
  }
  if (frequency === 'every_6h') {
    next.setHours(next.getHours() + 6, 0, 0, 0);
    return next.toISOString();
  }

  // daily
  const match = /^(\d{2}):(\d{2})$/.exec((timeOfDay || '').trim());
  const hour = match ? Math.min(23, Math.max(0, Number(match[1]))) : 3;
  const minute = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= fromDate.getTime() + 10_000) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

export function describeScheduleAction(action: ScheduleActionType, payload?: string): string {
  switch (action) {
    case 'power_start':
      return 'Start Server';
    case 'power_stop':
      return 'Stop Server';
    case 'power_restart':
      return 'Restart Server';
    case 'backup':
      return 'Buat Backup Snapshot';
    case 'console_command':
      return payload ? `Kirim Console: ${payload}` : 'Kirim Perintah Console';
  }
}

export async function executeServerSchedule(
  serverId: string,
  scheduleId: string,
  actorName = 'Scheduler Otomatis'
): Promise<ServerSchedule> {
  const schedule = getServerScheduleById(serverId, scheduleId);
  if (!schedule) {
    throw new Error('Jadwal tidak ditemukan.');
  }

  const server = getServerById(serverId);
  if (!server) {
    throw new Error('Server tidak ditemukan.');
  }

  const startedIso = new Date().toISOString();
  let status: 'success' | 'error' = 'success';
  let message = '';

  try {
    if (server.suspended) {
      throw new Error(
        `Server sedang disuspend${server.suspendedReason ? `: ${server.suspendedReason}` : '.'}`
      );
    }
    switch (schedule.action) {
      case 'power_start':
        await startServerProcess(serverId);
        message = 'Server berhasil dijalankan sesuai jadwal.';
        break;
      case 'power_stop':
        await stopServerProcess(serverId, false);
        message = 'Server dihentikan sesuai jadwal.';
        break;
      case 'power_restart':
        await restartServerProcess(serverId);
        message = 'Server berhasil di-restart sesuai jadwal.';
        break;
      case 'backup': {
        const bkp = await createServerBackup(
          serverId,
          `Auto: ${schedule.name}`,
          actorName,
          { autoPruneUnlocked: true }
        );
        message = `Backup ${bkp.filename} selesai dibuat.`;
        break;
      }
      case 'console_command': {
        const cmd = (schedule.payload || '').trim();
        if (!cmd) {
          throw new Error('Perintah console pada jadwal kosong.');
        }
        await sendCommandToServer(serverId, cmd);
        message = `Perintah "${cmd}" dikirim ke stdin server.`;
        break;
      }
    }
  } catch (err) {
    status = 'error';
    message = err instanceof Error ? err.message : 'Eksekusi jadwal gagal.';
  }

  const updated = await updateServerScheduleRecord(serverId, scheduleId, {
    lastRunAt: startedIso,
    lastRunStatus: status,
    lastRunMessage: message,
    nextRunAt: computeNextRunIso(schedule.frequency, schedule.timeOfDay),
  });

  await recordAuditLog({
    serverId,
    serverName: server.name,
    actorId: null,
    actorEmail: 'scheduler@cmnty.local',
    actorName,
    category: 'schedule',
    action: `schedule.${schedule.action}`,
    detail: `${schedule.name}: ${message}`,
    ip: 'scheduler',
  });

  return updated;
}

async function tickDueSchedules(): Promise<void> {
  if (!globalForScheduler.__cmntySchedulerRunningIds) {
    globalForScheduler.__cmntySchedulerRunningIds = new Set();
  }
  const running = globalForScheduler.__cmntySchedulerRunningIds;
  const nowMs = Date.now();
  const schedules = listAllSchedules();

  for (const sc of schedules) {
    if (!sc.enabled) continue;
    if (running.has(sc.id)) continue;
    const dueMs = Date.parse(sc.nextRunAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    running.add(sc.id);
    void executeServerSchedule(sc.serverId, sc.id, 'Scheduler Otomatis').finally(() => {
      running.delete(sc.id);
    });
  }
}

export function ensureSchedulerStarted(): void {
  if (globalForScheduler.__cmntySchedulerTimer || typeof setInterval === 'undefined') {
    return;
  }
  globalForScheduler.__cmntySchedulerTimer = setInterval(() => {
    void tickDueSchedules();
  }, 20_000);
  if (typeof globalForScheduler.__cmntySchedulerTimer.unref === 'function') {
    globalForScheduler.__cmntySchedulerTimer.unref();
  }
}
