import type { MetadataRoute } from 'next';
import { resolveAppOrigin } from '@/lib/env';

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = resolveAppOrigin();
  return [
    {
      url: `${baseUrl}/`,
      lastModified: new Date(),
      changeFrequency: 'weekly',
      priority: 1,
    },
  ];
}
