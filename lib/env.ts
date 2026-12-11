export function getPanelPort(): number {
  const candidates = [process.env.PORT, process.env.SERVER_PORT];
  for (const raw of candidates) {
    if (!raw) continue;
    const parsed = Number(String(raw).trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return 3000;
}

export function getPterodactylMemoryMb(): number | null {
  const raw = process.env.SERVER_MEMORY;
  if (!raw) return null;
  const parsed = Number(String(raw).trim());
  if (Number.isFinite(parsed) && parsed >= 64) {
    return Math.round(parsed);
  }
  return null;
}

export function isPterodactylEnvironment(): boolean {
  return Boolean(
    process.env.P_SERVER_UUID ||
      process.env.SERVER_PORT ||
      process.env.SERVER_MEMORY ||
      process.env.P_SERVER_ALLOCATION_LIMIT ||
      process.cwd().startsWith('/home/container')
  );
}

export function resolveAppOrigin(): string {
  const panelPort = getPanelPort();
  const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  const pteroUrl = process.env.P_SERVER_URL?.trim();
  const serverIp = process.env.SERVER_IP?.trim();

  const candidate =
    process.env.APP_URL?.trim() ||
    (railwayDomain ? `https://${railwayDomain}` : '') ||
    pteroUrl ||
    (serverIp && serverIp !== '0.0.0.0' ? `http://${serverIp}:${panelPort}` : '') ||
    `http://localhost:${panelPort}`;

  const normalized = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
  try {
    return new URL(normalized).origin;
  } catch {
    return `http://localhost:${panelPort}`;
  }
}
