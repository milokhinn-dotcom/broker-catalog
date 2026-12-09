import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Домен задаётся переменной SITE_URL, по умолчанию — рабочий домен проекта.
export default defineConfig({
  site: process.env.SITE_URL || 'https://rubroker.info',
  trailingSlash: 'always',
  integrations: [sitemap()],
  build: { inlineStylesheets: 'always' },
});
