import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'WanSpace — Panel Server Node.js & Python',
    short_name: 'WanSpace',
    description:
      'Kelola, pantau, dan jalankan server Node.js serta Python secara real-time di panel.wanspace.biz.id. Powered by cmnty.',
    start_url: '/',
    display: 'standalone',
    background_color: '#f8edd5',
    theme_color: '#f8edd5',
    lang: 'id',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
  };
}
