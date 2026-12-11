'use client';

import React from 'react';
import { MotionConfig } from 'motion/react';
import { Toaster } from 'sonner';
import { useThemeMode } from '@/lib/theme';

export default function AppProviders({ children }: { children: React.ReactNode }) {
  const themeMode = useThemeMode();
  const sonnerTheme = themeMode === 'system' ? 'system' : themeMode;

  return (
    <MotionConfig reducedMotion="user">
      {children}
      <Toaster
        position="top-right"
        theme={sonnerTheme}
        richColors
        closeButton
        duration={2800}
        toastOptions={{
          style: {
            fontFamily: 'var(--font-sans)',
            fontSize: '12px',
          },
        }}
      />
    </MotionConfig>
  );
}
