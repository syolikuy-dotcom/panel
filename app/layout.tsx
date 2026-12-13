import type { Metadata, Viewport } from 'next';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import AppProviders from '@/components/providers';
import ZhaherBackdrop from '@/components/zhaher-backdrop';
import { resolveAppOrigin } from '@/lib/env';
import './globals.css';

const appUrl = resolveAppOrigin();
const siteTitle = 'WanSpace — Node.js & Python Server Management Panel';
const siteDescription =
  'Panel manajemen server WanSpace (panel.wanspace.biz.id) untuk mengelola aplikasi Node.js dan Python secara real-time, aman, dan modern.';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f8edd5' },
    { media: '(prefers-color-scheme: dark)', color: '#141a36' },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  applicationName: 'WanSpace',
  title: {
    default: siteTitle,
    template: '%s | WanSpace',
  },
  description: siteDescription,
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    shortcut: '/icon.svg',
    apple: '/icon.svg',
  },
  keywords: [
    'WanSpace',
    'panel.wanspace.biz.id',
    'cmnty',
    'server panel',
    'Node.js manager',
    'Python server',
    'host dashboard',
    'process monitor',
    'file manager',
  ],
  authors: [{ name: 'WanSpace' }, { name: 'cmnty' }],
  creator: 'WanSpace · Powered by cmnty',
  publisher: 'WanSpace',
  category: 'Developer Tools',
  alternates: {
    canonical: '/',
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-snippet': -1,
      'max-image-preview': 'large',
      'max-video-preview': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'id_ID',
    url: '/',
    siteName: 'WanSpace',
    title: siteTitle,
    description: siteDescription,
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
  },
};

const structuredData = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'WanSpace',
  url: appUrl,
  applicationCategory: 'DeveloperApplication',
  operatingSystem: 'Linux',
  inLanguage: 'id',
  description: siteDescription,
  creator: {
    '@type': 'Organization',
    name: 'cmnty',
  },
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
  },
};

const initThemeScript = `(function(){try{var t=localStorage.getItem('nodal_theme')||'dark';var a=localStorage.getItem('cmnty_accent')||'violet';var d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var h=document.documentElement;h.setAttribute('data-theme',d?'dark':'light');h.classList.toggle('dark',d);h.setAttribute('data-accent',a);}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="id"
      className="dark"
      data-theme="dark"
      data-accent="violet"
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: initThemeScript }} />
      </head>
      <body
        className="font-sans antialiased bg-[var(--bg)] text-[var(--text)] min-h-dvh overflow-x-hidden selection:bg-[rgb(var(--acc)/0.28)]"
        suppressHydrationWarning
      >
        <script type="application/ld+json">{JSON.stringify(structuredData)}</script>
        <ZhaherBackdrop />
        <div className="relative z-[1] min-h-dvh flex flex-col">
          <AppProviders>{children}</AppProviders>
        </div>
      </body>
    </html>
  );
}
