// @ts-check
import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'

// Deployed to GitHub Pages at https://ouyang1030.github.io/<repo>/.
// The URL prefix is the repository name, so CI passes it in as PAGES_BASE
// (see docs.yml) — renaming the repo must not silently break every asset URL.
// The fallback only matters for local `npm run build`.
// If a custom domain is added later, set `site` to it and drop `base`.
export default defineConfig({
  site: 'https://ouyang1030.github.io',
  base: process.env.PAGES_BASE ?? '/databall_pro',
  integrations: [
    starlight({
      title: 'Databallpro Help Center',
      description:
        'Guides for annotating football video, drawing telestration, importing tracking data, and analysing the result.',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/ouyang1030/databall_pro',
        },
      ],
      // To add a language later: create src/content/docs/<lang>/... and list it here,
      // e.g. locales: { root: { label: 'English', lang: 'en' }, zh: { label: '简体中文', lang: 'zh-CN' } }
      locales: {
        root: { label: 'English', lang: 'en' },
      },
      sidebar: [
        {
          label: 'Fundamentals',
          items: [{ autogenerate: { directory: 'fundamentals' } }],
        },
        {
          label: 'Annotation',
          items: [{ autogenerate: { directory: 'annotation' } }],
        },
        {
          label: 'Telestration',
          items: [{ autogenerate: { directory: 'telestration' } }],
        },
        {
          label: 'Tracking Data',
          items: [{ autogenerate: { directory: 'tracking' } }],
        },
        {
          label: 'Analysis',
          items: [{ autogenerate: { directory: 'analysis' } }],
        },
        {
          label: 'Sharing',
          items: [{ autogenerate: { directory: 'sharing' } }],
        },
        {
          label: 'Reference',
          collapsed: true,
          items: [{ autogenerate: { directory: 'reference' } }],
        },
      ],
    }),
  ],
})
