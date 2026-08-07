// @ts-check
import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'

// Deployed to GitHub Pages at https://ouyang1030.github.io/DataballPro/ —
// the public releases repo publishes the site, so the URL prefix is ITS name,
// not this repository's. CI passes it in as PAGES_BASE (see docs.yml); the
// fallback only matters for local `npm run build`.
// If a custom domain is added later, set `site` to it and drop `base`.
export default defineConfig({
  site: 'https://ouyang1030.github.io',
  base: process.env.PAGES_BASE ?? '/DataballPro',
  integrations: [
    starlight({
      title: 'Databallpro Help Center',
      description:
        'Guides for annotating football video, drawing telestration, importing tracking data, and analysing the result.',
      // The application icon, copied from src-tauri/icons. It is a raster
      // logo with gradients, so there is no SVG source to use instead.
      favicon: '/favicon.png',
      components: {
        // Icon-only light/dark toggle instead of the built-in Light/Dark/Auto
        // dropdown — see the component for why a full override was needed.
        ThemeSelect: './src/components/ThemeSelect.astro',
        // Sizes the hero image by its real aspect ratio and larger — see the
        // component for why a full override was needed.
        Hero: './src/components/Hero.astro',
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          // Readers of the help center can only see the public repo.
          href: 'https://github.com/ouyang1030/DataballPro',
        },
      ],
      // English stays at the root (`/DataballPro/`), the translations live
      // under `/zh-cn/` and `/de/`. Pages that have no translation yet fall
      // back to the English text with a notice, so listing a locale here is
      // safe before src/content/docs/<locale>/ exists.
      defaultLocale: 'root',
      locales: {
        root: { label: 'English', lang: 'en' },
        'zh-cn': { label: '简体中文', lang: 'zh-CN' },
        de: { label: 'Deutsch', lang: 'de' },
      },
      sidebar: [
        {
          label: 'Fundamentals',
          translations: { 'zh-CN': '基础', de: 'Grundlagen' },
          items: [{ autogenerate: { directory: 'fundamentals' } }],
        },
        {
          label: 'Annotation',
          translations: { 'zh-CN': '事件标注', de: 'Annotation' },
          items: [{ autogenerate: { directory: 'annotation' } }],
        },
        {
          label: 'Telestration',
          translations: { 'zh-CN': '战术板绘制', de: 'Telestration' },
          items: [{ autogenerate: { directory: 'telestration' } }],
        },
        {
          label: 'Tracking Data',
          translations: { 'zh-CN': '追踪数据', de: 'Tracking-Daten' },
          items: [{ autogenerate: { directory: 'tracking' } }],
        },
        {
          label: 'Analysis',
          translations: { 'zh-CN': '分析', de: 'Analyse' },
          items: [{ autogenerate: { directory: 'analysis' } }],
        },
        {
          label: 'Sharing',
          translations: { 'zh-CN': '导出与分享', de: 'Teilen' },
          items: [{ autogenerate: { directory: 'sharing' } }],
        },
        {
          label: 'Reference',
          translations: { 'zh-CN': '参考', de: 'Referenz' },
          collapsed: true,
          items: [{ autogenerate: { directory: 'reference' } }],
        },
      ],
    }),
  ],
})
