'use client';

import { useEffect, useSyncExternalStore } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';
export type AccentColor = 'green' | 'blue' | 'violet' | 'orange' | 'pink';

export const ACCENT_PRESETS: {
  id: AccentColor;
  label: string;
  swatch: string;
  rgb: string;
}[] = [
  { id: 'green', label: 'Hijau', swatch: '#2ecc71', rgb: '46 204 113' },
  { id: 'blue', label: 'Biru', swatch: '#4aa3ff', rgb: '74 163 255' },
  { id: 'violet', label: 'Ungu', swatch: '#a98bff', rgb: '169 139 255' },
  { id: 'orange', label: 'Oranye', swatch: '#ff9a4d', rgb: '255 154 77' },
  { id: 'pink', label: 'Merah Muda', swatch: '#ff7aa8', rgb: '255 122 168' },
];

const THEME_STORAGE_KEY = 'nodal_theme';
const ACCENT_STORAGE_KEY = 'cmnty_accent';
const THEME_EVENT = 'nodal-theme-change';
const ACCENT_EVENT = 'cmnty-accent-change';

function subscribeTheme(callback: () => void): () => void {
  window.addEventListener('storage', callback);
  window.addEventListener(THEME_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(THEME_EVENT, callback);
  };
}

function getThemeSnapshot(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }
  } catch {
  }
  return 'light';
}

function getThemeServerSnapshot(): ThemeMode {
  return 'light';
}

export function saveThemeMode(nextMode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, nextMode);
    window.dispatchEvent(new Event(THEME_EVENT));
  } catch {
  }
}

export function useThemeMode(): ThemeMode {
  const themeMode = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const shouldUseDark =
        themeMode === 'dark' || (themeMode === 'system' && media.matches);
      const html = document.documentElement;
      html.classList.toggle('dark', shouldUseDark);
      html.setAttribute('data-theme', shouldUseDark ? 'dark' : 'light');

      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute('content', shouldUseDark ? '#141a36' : '#f8edd5');
      }
    };

    applyTheme();

    if (themeMode === 'system') {
      media.addEventListener('change', applyTheme);
      return () => media.removeEventListener('change', applyTheme);
    }
    return undefined;
  }, [themeMode]);

  return themeMode;
}

function subscribeAccent(callback: () => void): () => void {
  window.addEventListener('storage', callback);
  window.addEventListener(ACCENT_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(ACCENT_EVENT, callback);
  };
}

function getAccentSnapshot(): AccentColor {
  try {
    const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (
      saved === 'green' ||
      saved === 'blue' ||
      saved === 'violet' ||
      saved === 'orange' ||
      saved === 'pink'
    ) {
      return saved;
    }
  } catch {
  }
  return 'green';
}

function getAccentServerSnapshot(): AccentColor {
  return 'green';
}

export function saveAccentColor(nextAccent: AccentColor): void {
  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, nextAccent);
    window.dispatchEvent(new Event(ACCENT_EVENT));
  } catch {
  }
}

export function useAccentColor(): AccentColor {
  const accent = useSyncExternalStore(
    subscribeAccent,
    getAccentSnapshot,
    getAccentServerSnapshot
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-accent', accent);
  }, [accent]);

  return accent;
}
