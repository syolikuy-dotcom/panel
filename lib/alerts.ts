'use client';

import Swal from 'sweetalert2';
import { toast } from 'sonner';

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.documentElement.classList.contains('dark') ||
    document.documentElement.getAttribute('data-theme') === 'dark'
  );
}

function getBaseColors() {
  const dark = isDarkTheme();
  return {
    background: dark ? '#242c58' : '#fff8e8',
    color: dark ? '#f2f5ff' : '#1b1b1b',
  };
}

export async function showSuccessToast(title: string, text?: string): Promise<void> {
  toast.success(title, text ? { description: text } : undefined);
}

export async function showInfoToast(title: string, text?: string): Promise<void> {
  toast.info(title, text ? { description: text } : undefined);
}

export async function showWarningToast(title: string, text?: string): Promise<void> {
  toast.warning(title, text ? { description: text } : undefined);
}

export async function showErrorToast(title: string, text?: string): Promise<void> {
  toast.error(title, text ? { description: text } : undefined);
}

export async function showErrorAlert(title: string, text?: string): Promise<void> {
  const colors = getBaseColors();
  await Swal.fire({
    icon: 'error',
    title,
    text,
    confirmButtonText: 'Tutup',
    confirmButtonColor: isDarkTheme() ? '#ff5d6c' : '#e5484d',
    heightAuto: false,
    background: colors.background,
    color: colors.color,
    customClass: {
      popup: 'cmnty-swal-popup',
      title: 'cmnty-swal-title',
      htmlContainer: 'cmnty-swal-html',
    },
  });
}

export async function showWarningAlert(title: string, text?: string): Promise<void> {
  const colors = getBaseColors();
  await Swal.fire({
    icon: 'warning',
    title,
    text,
    confirmButtonText: 'Mengerti',
    confirmButtonColor: isDarkTheme() ? '#ffd45e' : '#f2c94c',
    heightAuto: false,
    background: colors.background,
    color: colors.color,
    customClass: {
      popup: 'cmnty-swal-popup',
      title: 'cmnty-swal-title',
      htmlContainer: 'cmnty-swal-html',
    },
  });
}

export async function showConfirmDialog(options: {
  title: string;
  text: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
}): Promise<boolean> {
  const colors = getBaseColors();
  const dark = isDarkTheme();
  const result = await Swal.fire({
    icon: options.destructive ? 'warning' : 'question',
    title: options.title,
    text: options.text,
    showCancelButton: true,
    confirmButtonText: options.confirmText || 'Konfirmasi',
    cancelButtonText: options.cancelText || 'Batal',
    confirmButtonColor: options.destructive
      ? dark
        ? '#ff5d6c'
        : '#e5484d'
      : '#2ecc71',
    cancelButtonColor: dark ? '#38447d' : '#ecdcb6',
    reverseButtons: true,
    heightAuto: false,
    background: colors.background,
    color: colors.color,
    customClass: {
      popup: 'cmnty-swal-popup',
      title: 'cmnty-swal-title',
      htmlContainer: 'cmnty-swal-html',
    },
  });
  return result.isConfirmed;
}
