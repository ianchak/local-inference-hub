import { defineConfig } from '@stati/core';

export default defineConfig({
  site: {
    title: 'Local Inference Hub',
    description: 'Self-hosted AI gateway, provider budgets, usage monitoring and agent jobs.',
    baseUrl: process.env.URL || 'http://localhost:3000',
    defaultLocale: 'en-US'
  },
  isg: { enabled: false },
  search: { enabled: true, hashFilename: true, fields: ['description'], includeHomePage: true },
  sitemap: { enabled: true },
  robots: { enabled: true, sitemap: true },
  dev: { port: 3000, open: false }
});
