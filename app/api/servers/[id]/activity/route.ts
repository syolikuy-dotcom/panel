import { NextRequest, NextResponse } from 'next/server';
import { listAuditLogs } from '@/lib/db';
import { requireServerAccess } from '@/lib/guards';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'activity.read', 'servers:read');
  if (access.error) return access.error;

  const { searchParams } = new URL(req.url);
  const category = (searchParams.get('category') || 'all').trim();
  const q = (searchParams.get('q') || '').trim().toLowerCase();

  let logs = listAuditLogs({ serverId: id, limit: 200 });
  if (category && category !== 'all') {
    logs = logs.filter((item) => item.category === category);
  }
  if (q) {
    logs = logs.filter(
      (item) =>
        item.action.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q) ||
        item.actorName.toLowerCase().includes(q) ||
        item.actorEmail.toLowerCase().includes(q)
    );
  }

  return NextResponse.json({ logs });
}
