import type { Metadata } from 'next';
import AuthScreen from '@/components/auth-form';
import { getPanelDomainHost } from '@/lib/env';
import { getTurnstileSiteKey, isTurnstileRequired } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Daftar Akun',
  description: 'Buat akun baru di panel manajemen server WanSpace (panel.wanspace.biz.id).',
};

export default function RegisterPage() {
  return (
    <AuthScreen
      initialMode="register"
      turnstileSiteKey={getTurnstileSiteKey()}
      turnstileRequired={isTurnstileRequired()}
      panelDomain={getPanelDomainHost()}
    />
  );
}
