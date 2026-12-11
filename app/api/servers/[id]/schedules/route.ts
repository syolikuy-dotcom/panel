import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerScheduleRecord,
  deleteServerScheduleRecord,
  getServerScheduleById,
  listServerSchedules,
  recordAuditLog,
  updateServerScheduleRecord,
} from '@/lib/db';
import { requireServerAccess } from '@/lib/guards';
import { getClientIp } from '@/lib/rate-limit';
import {
  computeNextRunIso,
  ensureSchedulerStarted,
  executeServerSchedule,
} from '@/lib/scheduler';
import { unwrapTransportBody } from '@/lib/transport';
import type { ServerSchedule } from '@/lib/types';

const createScheduleSchema = z.object({
  name: z.string().trim().min(2, 'Nama jadwal minimal 2 karakter.').max(60),
  frequency: z.enum(['every_15m', 'hourly', 'every_6h', 'daily']),
  timeOfDay: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Format jam harus HH:MM.')
    .optional(),
  action: z.enum(['power_start', 'power_stop', 'power_restart', 'backup', 'console_command']),
  payload: z.string().trim().max(200).optional(),
  enabled: z.boolean().optional(),
});

const patchScheduleSchema = z.object({
  scheduleId: z.string().trim().min(1),
  action: z.enum(['toggle', 'run', 'delete']).optional(),
  enabled: z.boolean().optional(),
  name: z.string().trim().min(2).max(60).optional(),
  frequency: z.enum(['every_15m', 'hourly', 'every_6h', 'daily']).optional(),
  timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  taskAction: z
    .enum(['power_start', 'power_stop', 'power_restart', 'backup', 'console_command'])
    .optional(),
  payload: z.string().trim().max(200).optional(),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'schedules.manage', 'servers:read');
  if (access.error) return access.error;

  ensureSchedulerStarted();
  return NextResponse.json({ schedules: listServerSchedules(id) });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(
    req,
    id,
    'schedules.manage',
    ['schedules:write', 'servers:write'],
    { allowWhenSuspended: false }
  );
  if (access.error) return access.error;

  ensureSchedulerStarted();

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = createScheduleSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Konfigurasi jadwal tidak valid.' },
        { status: 400 }
      );
    }

    const d = parsed.data;
    if (d.action === 'console_command' && !d.payload?.trim()) {
      return NextResponse.json(
        { error: 'Perintah console wajib diisi untuk aksi Kirim Console.' },
        { status: 400 }
      );
    }

    const existing = listServerSchedules(id);
    if (existing.length >= 20) {
      return NextResponse.json(
        { error: 'Maksimal 20 jadwal tugas per server.' },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const schedule: ServerSchedule = {
      id: `sch_${crypto.randomBytes(5).toString('hex')}`,
      serverId: id,
      name: d.name,
      frequency: d.frequency,
      timeOfDay: d.frequency === 'daily' ? d.timeOfDay || '03:00' : undefined,
      action: d.action,
      payload: d.action === 'console_command' ? d.payload?.trim() : undefined,
      enabled: d.enabled ?? true,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunMessage: null,
      nextRunAt: computeNextRunIso(d.frequency, d.timeOfDay),
      createdAt: now,
      updatedAt: now,
    };

    await createServerScheduleRecord(schedule);
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'schedule',
      action: 'schedule.create',
      detail: `Membuat jadwal "${schedule.name}" (${schedule.frequency})`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ schedule }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat jadwal.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(
    req,
    id,
    'schedules.manage',
    ['schedules:write', 'servers:write'],
    { allowWhenSuspended: false }
  );
  if (access.error) return access.error;

  ensureSchedulerStarted();

  try {
    const raw = unwrapTransportBody(await req.json());
    const parsed = patchScheduleSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Payload pembaruan jadwal tidak valid.' },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const current = getServerScheduleById(id, d.scheduleId);
    if (!current) {
      return NextResponse.json({ error: 'Jadwal tidak ditemukan.' }, { status: 404 });
    }

    if (d.action === 'run') {
      const executed = await executeServerSchedule(id, d.scheduleId, access.user.name);
      return NextResponse.json({ schedule: executed });
    }

    if (d.action === 'delete') {
      const removed = await deleteServerScheduleRecord(id, d.scheduleId);
      if (!removed) {
        return NextResponse.json({ error: 'Jadwal tidak ditemukan.' }, { status: 404 });
      }
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'schedule',
        action: 'schedule.delete',
        detail: `Menghapus jadwal "${current.name}"`,
        ip: getClientIp(req),
      });
      return NextResponse.json({ ok: true });
    }

    const nextEnabled =
      d.action === 'toggle' ? !current.enabled : d.enabled ?? current.enabled;
    const nextFreq = d.frequency ?? current.frequency;
    const nextTime = d.timeOfDay ?? current.timeOfDay;
    const nextAction = d.taskAction ?? current.action;
    const nextPayload = d.payload !== undefined ? d.payload : current.payload;

    if (nextAction === 'console_command' && !nextPayload?.trim()) {
      return NextResponse.json(
        { error: 'Perintah console wajib diisi untuk aksi Kirim Console.' },
        { status: 400 }
      );
    }

    const updated = await updateServerScheduleRecord(id, d.scheduleId, {
      enabled: nextEnabled,
      name: d.name ?? current.name,
      frequency: nextFreq,
      timeOfDay: nextFreq === 'daily' ? nextTime || '03:00' : undefined,
      action: nextAction,
      payload: nextAction === 'console_command' ? nextPayload?.trim() : undefined,
      nextRunAt: computeNextRunIso(nextFreq, nextTime),
    });

    const isToggleOnly =
      d.action === 'toggle' ||
      (d.enabled !== undefined &&
        d.name === undefined &&
        d.frequency === undefined &&
        d.taskAction === undefined &&
        d.payload === undefined);

    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'schedule',
      action: 'schedule.update',
      detail: isToggleOnly
        ? `${updated.enabled ? 'Mengaktifkan' : 'Menjeda'} jadwal "${updated.name}"`
        : `Memperbarui konfigurasi jadwal "${updated.name}"`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ schedule: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui jadwal.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(
    req,
    id,
    'schedules.manage',
    ['schedules:write', 'servers:write'],
    { allowWhenSuspended: false }
  );
  if (access.error) return access.error;

  const { searchParams } = new URL(req.url);
  const scheduleId = searchParams.get('scheduleId') || '';
  if (!scheduleId) {
    return NextResponse.json({ error: 'ID jadwal wajib disertakan.' }, { status: 400 });
  }

  const existing = getServerScheduleById(id, scheduleId);
  const removed = await deleteServerScheduleRecord(id, scheduleId);
  if (!removed) {
    return NextResponse.json({ error: 'Jadwal tidak ditemukan.' }, { status: 404 });
  }

  await recordAuditLog({
    serverId: id,
    serverName: access.server.name,
    actorId: access.user.id,
    actorEmail: access.user.email,
    actorName: access.user.name,
    category: 'schedule',
    action: 'schedule.delete',
    detail: `Menghapus jadwal "${existing?.name || scheduleId}"`,
    ip: getClientIp(req),
  });

  return NextResponse.json({ ok: true });
}
