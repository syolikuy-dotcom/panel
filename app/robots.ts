import type { MetadataRoute } from 'next';
import { resolveAppOrigin } from '@/lib/env';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = resolveAppOrigin();
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/'],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
    host: baseUrl,
  };
}
