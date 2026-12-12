import type { Metadata } from 'next';
import AuthScreen from '@/components/auth-form';
import { getPanelDomainHost } from '@/lib/env';
import { getTurnstileSiteKey, isTurnstileRequired } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Masuk',
  description: 'Masuk ke panel manajemen server WanSpace (panel.wanspace.biz.id).',
};

export default function LoginPage() {
  return (
    <AuthScreen
      initialMode="login"
      turnstileSiteKey={getTurnstileSiteKey()}
      turnstileRequired={isTurnstileRequired()}
      panelDomain={getPanelDomainHost()}
    />
  );
}
