import { defineCollection } from 'astro:content';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';
import { docsLoader } from './lib/docs.mjs';

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  i18n: defineCollection({
    loader: async () => [{ id: 'en', 'page.editLink': 'Edit this page on GitHub' }],
    schema: i18nSchema(),
  }),
};
