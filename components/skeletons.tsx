'use client';

import React from 'react';

export function ShimmerBlock({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton-shimmer rounded-[12px] ${className}`} />;
}

export function HostStatsSkeleton() {
  return (
    <div className="zh-card p-4 space-y-4" aria-hidden="true">
      <div className="flex items-center gap-2 pb-3 border-b-[2px] border-dashed border-[rgb(var(--wpc)/0.14)]">
        <ShimmerBlock className="w-5 h-5 rounded-[7px] shrink-0" />
        <ShimmerBlock className="h-4 w-44" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="zh-card-sm p-3 space-y-2.5 bg-[var(--card2)]">
            <div className="flex items-center justify-between gap-2">
              <ShimmerBlock className="h-3.5 w-24" />
              <ShimmerBlock className="h-3.5 w-10" />
            </div>
            <ShimmerBlock className="h-2.5 w-full rounded-full" />
            <div className="flex items-center justify-between gap-2">
              <ShimmerBlock className="h-3 w-20" />
              <ShimmerBlock className="h-3 w-20" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ServerCardsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" aria-hidden="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="zh-card p-4 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1.5 flex-1">
                <ShimmerBlock className="h-3 w-24" />
                <ShimmerBlock className="h-5 w-36" />
              </div>
              <ShimmerBlock className="h-6 w-16 rounded-[9px]" />
            </div>
            <ShimmerBlock className="h-9 w-full rounded-[12px]" />
          </div>

          <div className="pt-3 border-t-[2px] border-dashed border-[rgb(var(--wpc)/0.14)] flex items-center justify-between">
            <ShimmerBlock className="h-3.5 w-32" />
            <ShimmerBlock className="h-4 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DashboardContentSkeleton() {
  return (
    <div className="space-y-5 pb-8" role="status" aria-label="Memuat dashboard server">
      <span className="sr-only">Memuat dashboard server...</span>

      <div className="zh-hero !py-5 space-y-4" aria-hidden="true">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-2">
            <ShimmerBlock className="h-4 w-32" />
            <ShimmerBlock className="h-7 w-52" />
          </div>
          <ShimmerBlock className="w-11 h-11 rounded-[15px]" />
        </div>
        <div className="grid grid-cols-3 gap-2.5">
          {[0, 1, 2].map((i) => (
            <ShimmerBlock key={i} className="h-16 rounded-[15px]" />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="zh-card p-3.5 space-y-2.5">
            <ShimmerBlock className="w-10 h-10 rounded-[13px]" />
            <ShimmerBlock className="h-4 w-24" />
            <ShimmerBlock className="h-3 w-28" />
          </div>
        ))}
      </div>

      <ServerCardsSkeleton count={3} />
    </div>
  );
}

export function HostRouteSkeleton() {
  return (
    <div className="space-y-5 pb-12" role="status" aria-label="Memuat resource host">
      <span className="sr-only">Memuat resource host...</span>
      <ShimmerBlock className="h-24 w-full rounded-[24px]" />
      <HostStatsSkeleton />
      <div className="zh-card p-4 space-y-3" aria-hidden="true">
        <ShimmerBlock className="h-4 w-44" />
        <ShimmerBlock className="h-[190px] w-full rounded-[14px]" />
      </div>
    </div>
  );
}

export function ConsoleLinesSkeleton() {
  const widths = ['w-64', 'w-80', 'w-56', 'w-72', 'w-48', 'w-60'];
  return (
    <div className="space-y-2 py-1" role="status" aria-label="Menghubungkan stream console">
      <span className="sr-only">Menghubungkan stream console...</span>
      {widths.map((w, idx) => (
        <div key={idx} className="flex items-center gap-2 h-5" aria-hidden="true">
          <ShimmerBlock className="h-3.5 w-28 shrink-0" />
          <ShimmerBlock className={`h-3.5 ${w} max-w-full`} />
        </div>
      ))}
    </div>
  );
}

export function FileManagerSkeleton() {
  const nameWidths = ['w-32', 'w-44', 'w-28', 'w-40', 'w-36', 'w-48', 'w-24', 'w-36'];
  return (
    <div role="status" aria-label="Memuat daftar file">
      <span className="sr-only">Memuat daftar file...</span>
      <div className="p-3 space-y-2" aria-hidden="true">
        {nameWidths.map((w, idx) => (
          <div key={idx} className="px-2 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 flex-1 min-w-0">
              <ShimmerBlock className="w-5 h-5 rounded-[6px] shrink-0" />
              <ShimmerBlock className={`h-4 ${w} max-w-full`} />
            </div>
            <ShimmerBlock className="w-8 h-8 rounded-[10px] shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function FileEditorSkeleton() {
  const lineWidths = ['w-48', 'w-72', 'w-64', 'w-32', 'w-80', 'w-96', 'w-56', 'w-72'];
  return (
    <div
      className="p-4 space-y-3 min-h-[380px] bg-[#141a36]"
      role="status"
      aria-label="Membuka isi file"
    >
      <span className="sr-only">Membuka isi file...</span>
      {lineWidths.map((w, idx) => (
        <ShimmerBlock key={idx} className={`h-4 ${w} max-w-full`} />
      ))}
    </div>
  );
}

export function ServerWorkspaceSkeleton({
  tab = 'console',
}: {
  tab?: 'console' | 'files' | 'schedules' | 'activity' | 'settings';
}) {
  return (
    <div className="space-y-5 pb-10" role="status" aria-label="Memuat workspace server">
      <span className="sr-only">Memuat workspace server...</span>

      <div className="zh-card p-4 flex flex-col md:flex-row md:items-center justify-between gap-3" aria-hidden="true">
        <div className="space-y-2">
          <ShimmerBlock className="h-3.5 w-44" />
          <ShimmerBlock className="h-6 w-52" />
        </div>
        <div className="flex items-center gap-2 overflow-x-auto zh-no-scrollbar">
          {[0, 1, 2, 3, 4].map((i) => (
            <ShimmerBlock key={i} className="h-9 w-22 rounded-[12px]" />
          ))}
        </div>
      </div>

      {tab === 'console' ? (
        <div className="space-y-4" aria-hidden="true">
          <div className="zh-card p-3 grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <ShimmerBlock key={i} className="h-10 w-full rounded-[13px]" />
            ))}
          </div>
          <div className="zh-card p-4 h-[360px]">
            <ConsoleLinesSkeleton />
          </div>
        </div>
      ) : (
        <div className="zh-card p-4 space-y-3" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <ShimmerBlock key={i} className="h-14 w-full rounded-[14px]" />
          ))}
        </div>
      )}
    </div>
  );
}

export function GlobalChatSkeleton() {
  return (
    <div className="space-y-4 pb-6" role="status" aria-label="Memuat Global Chat">
      <span className="sr-only">Memuat Global Chat...</span>
      <ShimmerBlock className="h-24 w-full rounded-[26px]" />
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_272px] gap-4" aria-hidden="true">
        <div className="zh-card p-4 space-y-3 min-h-[420px]">
          <ShimmerBlock className="h-10 w-full rounded-[12px]" />
          <ShimmerBlock className="h-14 w-3/4 rounded-[18px]" />
          <div className="flex justify-end">
            <ShimmerBlock className="h-14 w-2/3 rounded-[18px]" />
          </div>
          <ShimmerBlock className="h-16 w-4/5 rounded-[18px]" />
          <div className="flex justify-end">
            <ShimmerBlock className="h-12 w-1/2 rounded-[18px]" />
          </div>
        </div>
        <div className="hidden lg:block zh-card p-4 space-y-3">
          <ShimmerBlock className="h-5 w-32" />
          <ShimmerBlock className="h-10 w-full rounded-[12px]" />
          <ShimmerBlock className="h-10 w-full rounded-[12px]" />
          <ShimmerBlock className="h-10 w-full rounded-[12px]" />
        </div>
      </div>
    </div>
  );
}

export function AdminTableSkeleton({ section = 'users' }: { section?: 'users' | 'servers' }) {
  return (
    <div className="space-y-3 p-3" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="zh-card-sm p-3.5 flex items-center justify-between gap-3">
          <div className="space-y-1.5 flex-1">
            <ShimmerBlock className="h-4 w-40" />
            <ShimmerBlock className="h-3.5 w-56 max-w-full" />
          </div>
          <ShimmerBlock className={`h-8 rounded-[10px] ${section === 'servers' ? 'w-28' : 'w-20'}`} />
        </div>
      ))}
    </div>
  );
}

export function AdminRouteSkeleton({ section = 'users' }: { section?: 'users' | 'servers' }) {
  return (
    <div className="space-y-5 pb-12" role="status" aria-label="Memuat panel admin">
      <span className="sr-only">Memuat panel admin...</span>
      <ShimmerBlock className="h-24 w-full rounded-[24px]" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="zh-card p-4 space-y-2">
            <ShimmerBlock className="h-3.5 w-24" />
            <ShimmerBlock className="h-6 w-16" />
          </div>
        ))}
      </div>
      <div className="zh-card p-2">
        <AdminTableSkeleton section={section} />
      </div>
    </div>
  );
}

export function WorkspaceBootSkeleton({
  routeKind = 'dashboard',
  serverTab = 'console',
  adminSection = 'users',
}: {
  routeKind?: 'dashboard' | 'chat' | 'server' | 'admin' | 'host';
  serverTab?: 'console' | 'files' | 'schedules' | 'activity' | 'settings';
  adminSection?: 'users' | 'servers';
}) {
  return (
    <div
      className="min-h-dvh text-[var(--text)] flex overflow-x-clip"
      role="status"
      aria-label="Memuat panel WanSpace"
    >
      <span className="sr-only">Memuat panel WanSpace...</span>

      <aside
        className="hidden lg:flex lg:sticky lg:top-0 lg:h-dvh w-[264px] bg-[var(--bg2)] border-r-[2.5px] border-[var(--ink)] flex-col shrink-0"
        aria-hidden="true"
      >
        <div className="h-16 px-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card)] flex items-center gap-2.5">
          <ShimmerBlock className="w-9 h-9 rounded-[12px]" />
          <ShimmerBlock className="h-5 w-20" />
        </div>
        <div className="flex-1 p-3 space-y-3">
          <ShimmerBlock className="h-11 w-full rounded-[15px]" />
          <ShimmerBlock className="h-10 w-full rounded-[14px]" />
          <ShimmerBlock className="h-10 w-full rounded-[14px]" />
          <ShimmerBlock className="h-10 w-full rounded-[14px]" />
        </div>
        <div className="p-3 border-t-[2.5px] border-[var(--ink)] bg-[var(--card)] space-y-2">
          <ShimmerBlock className="h-9 w-full rounded-[14px]" />
          <ShimmerBlock className="h-12 w-full rounded-[13px]" />
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header
          className="h-16 border-b-[2.5px] border-[var(--ink)] bg-[var(--card)] px-4 sm:px-6 flex items-center justify-between gap-4"
          aria-hidden="true"
        >
          <div className="flex items-center gap-3">
            <ShimmerBlock className="lg:hidden w-10 h-10 rounded-[13px]" />
            <ShimmerBlock className="h-4 w-40" />
          </div>
          <ShimmerBlock className="h-9 w-28 rounded-[12px]" />
        </header>

        <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full mx-auto">
          {routeKind === 'server' ? (
            <ServerWorkspaceSkeleton tab={serverTab} />
          ) : routeKind === 'chat' ? (
            <GlobalChatSkeleton />
          ) : routeKind === 'admin' ? (
            <AdminRouteSkeleton section={adminSection} />
          ) : routeKind === 'host' ? (
            <HostRouteSkeleton />
          ) : (
            <DashboardContentSkeleton />
          )}
        </main>
      </div>
    </div>
  );
}
