import type { HostInfo } from './types';

export interface ResourceOption {
  value: number;
  label: string;
}

export const MAX_SERVER_MEMORY_MB = 1024;
export const MAX_SERVER_CPU_PERCENT = 35;

export const MIN_MEMORY_MB = 256;
export const MIN_CONTAINER_MEMORY_MB = 128;
export const MIN_CPU_PERCENT = 10;
export const MIN_PREFERRED_MEMORY_MB = 1024;
export const MIN_PREFERRED_CPU_PERCENT = 35;

export const MEMORY_PRESETS_MB = [128, 256, 384, 512, 768, 1024];

export const CPU_PRESETS_PERCENT = [10, 15, 20, 25, 30, 35];

export function formatMemoryLabel(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${mb} MB (${mb / 1024} GB)`;
  }
  if (mb >= 1024) {
    return `${mb} MB (${Number((mb / 1024).toFixed(1))} GB)`;
  }
  return `${mb} MB`;
}

export function formatCpuLabel(percent: number): string {
  const cores = percent / 100;
  const coreStr = String(Number(cores.toFixed(2)));
  return `${percent}% (${coreStr} ${cores === 1 ? 'Core' : 'Cores'})`;
}

export function getHostMaxMemoryMb(
  host?: Pick<HostInfo, 'totalMemoryMb'> | null
): number {
  if (!host || !host.totalMemoryMb || host.totalMemoryMb <= 0) {
    return MAX_SERVER_MEMORY_MB;
  }
  return Math.max(MIN_CONTAINER_MEMORY_MB, Math.round(host.totalMemoryMb));
}

export function getHostMaxCpuPercent(
  host?: Pick<HostInfo, 'cpuCores'> | null
): number {
  if (!host || !host.cpuCores || host.cpuCores <= 0) {
    return 100;
  }
  return Math.max(100, Math.round(host.cpuCores * 100));
}

export function getPerServerMaxMemoryMb(
  host?: Pick<HostInfo, 'totalMemoryMb'> | null
): number {
  const totalMemoryMb = getHostMaxMemoryMb(host);
  if (totalMemoryMb < MAX_SERVER_MEMORY_MB) {
    return Math.max(
      MIN_CONTAINER_MEMORY_MB,
      Math.floor(totalMemoryMb / 128) * 128 || MIN_CONTAINER_MEMORY_MB
    );
  }
  return MAX_SERVER_MEMORY_MB;
}

export function getPerServerMaxCpuPercent(
  host?: Pick<HostInfo, 'cpuCores'> | null
): number {
  const totalCpu = getHostMaxCpuPercent(host);
  return Math.max(MIN_CPU_PERCENT, Math.min(MAX_SERVER_CPU_PERCENT, totalCpu));
}

export function getEffectiveMinMemoryMb(effectiveMaxMem?: number): number {
  if (typeof effectiveMaxMem === 'number' && effectiveMaxMem > 0 && effectiveMaxMem < MIN_MEMORY_MB) {
    return MIN_CONTAINER_MEMORY_MB;
  }
  return MIN_MEMORY_MB;
}

export function getEffectiveMinCpuPercent(_effectiveMaxCpu?: number): number {
  return MIN_CPU_PERCENT;
}

export function getAvailableMemoryMb(
  host?: Pick<HostInfo, 'totalMemoryMb' | 'availableMemoryMb'> | null,
  currentServerMemoryMb = 0
): number {
  if (!host) {
    return Math.max(MAX_SERVER_MEMORY_MB, currentServerMemoryMb);
  }
  const maxTotal = getHostMaxMemoryMb(host);
  const available = Math.max(0, Math.round(host.availableMemoryMb)) + currentServerMemoryMb;
  return Math.min(maxTotal, available);
}

export function getAvailableCpuPercent(
  host?: Pick<HostInfo, 'cpuCores' | 'availableCpuPercent'> | null,
  currentServerCpuPercent = 0
): number {
  if (!host) {
    return Math.max(MAX_SERVER_CPU_PERCENT, currentServerCpuPercent);
  }
  const maxTotal = getHostMaxCpuPercent(host);
  const available = Math.max(0, Math.round(host.availableCpuPercent)) + currentServerCpuPercent;
  return Math.min(maxTotal, available);
}

export function getHostMemoryOptions(
  host?: Pick<HostInfo, 'totalMemoryMb' | 'availableMemoryMb'> | null,
  currentServerMemoryMb = 0
): ResourceOption[] {
  const maxAvail = getAvailableMemoryMb(host, currentServerMemoryMb);
  const perServerCap = getPerServerMaxMemoryMb(host);
  const effectiveMax = Math.min(maxAvail, perServerCap);
  const minFloor =
    (host?.totalMemoryMb && host.totalMemoryMb < MAX_SERVER_MEMORY_MB) || effectiveMax < MIN_MEMORY_MB
      ? MIN_CONTAINER_MEMORY_MB
      : MIN_MEMORY_MB;
  const values = new Set<number>();

  for (const preset of MEMORY_PRESETS_MB) {
    if (preset >= minFloor && preset <= effectiveMax) {
      values.add(preset);
    }
  }

  if (currentServerMemoryMb >= MIN_CONTAINER_MEMORY_MB) {
    values.add(currentServerMemoryMb);
  }

  return Array.from(values)
    .sort((a, b) => a - b)
    .map((val) => ({
      value: val,
      label:
        val > perServerCap
          ? `${formatMemoryLabel(val)} (Legacy)`
          : formatMemoryLabel(val),
    }));
}

export function getHostCpuOptions(
  host?: Pick<HostInfo, 'cpuCores' | 'availableCpuPercent'> | null,
  currentServerCpuPercent = 0
): ResourceOption[] {
  const maxAvail = getAvailableCpuPercent(host, currentServerCpuPercent);
  const perServerCap = getPerServerMaxCpuPercent(host);
  const effectiveMax = Math.min(maxAvail, perServerCap);
  const values = new Set<number>();

  for (const preset of CPU_PRESETS_PERCENT) {
    if (preset <= effectiveMax) {
      values.add(preset);
    }
  }

  if (currentServerCpuPercent >= MIN_CPU_PERCENT) {
    values.add(currentServerCpuPercent);
  }

  return Array.from(values)
    .sort((a, b) => a - b)
    .map((val) => ({
      value: val,
      label:
        val > perServerCap
          ? `${formatCpuLabel(val)} (Legacy)`
          : formatCpuLabel(val),
    }));
}

export function getDefaultMemoryMb(
  host?: Pick<HostInfo, 'totalMemoryMb' | 'availableMemoryMb'> | null
): number {
  const options = getHostMemoryOptions(host, 0);
  const preferred512 = options.find((o) => o.value === 512);
  if (preferred512) return preferred512.value;
  const preferred256 = options.find((o) => o.value === 256);
  if (preferred256) return preferred256.value;
  return options[0]?.value ?? MIN_MEMORY_MB;
}

export function getDefaultCpuPercent(
  host?: Pick<HostInfo, 'cpuCores' | 'availableCpuPercent'> | null
): number {
  const options = getHostCpuOptions(host, 0);
  const preferred25 = options.find((o) => o.value === 25);
  if (preferred25) return preferred25.value;
  const preferred20 = options.find((o) => o.value === 20);
  if (preferred20) return preferred20.value;
  return options[options.length - 1]?.value ?? MIN_CPU_PERCENT;
}
