# DataballPro Help Center

Source of the public [Help Center](https://ouyang1030.github.io/DataballPro/), built
with [Astro Starlight](https://starlight.astro.build).

A push to `main` that touches this folder publishes it. `.github/workflows/docs.yml`
builds it with `PAGES_BASE=/DataballPro` and pushes only the generated `dist/`, with a
`.nojekyll` so that GitHub Pages serves `_astro/`, to the `gh-pages` branch of the
public `ouyang1030/DataballPro` repository.

## Commands

Run them in `docs-site/` with Node 24. The folder has its own `package.json`. Of the app's checks, only Prettier covers it: run `npm run format` in the root before you commit.

| Command           | Does                                    |
| ----------------- | --------------------------------------- |
| `npm install`     | Install dependencies                    |
| `npm run dev`     | Dev server at `localhost:4321`          |
| `npm run build`   | Build to `dist/`, with the search index |
| `npm run preview` | Serve the built site                    |

## Writing pages

Pages are in `src/content/docs/`: English at the root, translations in `zh-cn/` and
`de/`. The guides (`fundamentals/` to `sharing/`) are short task pages, `reference/`
holds what people look up. The sidebar follows the folders, so a new page only needs a
`title` and a `description`. The home page, the download page, the header and the footer
take their texts from `src/lib/i18n.ts`.

- Change all three languages together.
- Keep it short: steps for tasks, tables for lookup, no implementation detail. Explain
  each thing once and link to it from elsewhere.
- Name buttons and dialogs exactly as the app does in that language (`locales/*.json`):
  bold in English and German, in 「」 without bold in Chinese.
- Leave out what the screen already shows, reasons nobody needs, and slogans. Describe a
  picture in a few words.
- After renaming a heading, update the links to its anchor. The build does not check
  them.
- Everything becomes public: invented players only, no match footage or club logos.

`SCREENSHOTS.md` lists the missing screenshots. Each has a
`<!-- TODO(screenshot): … -->` comment in its page.

## Adding a language

1. Mirror the English tree in `src/content/docs/<lang>/`.
2. Add the locale and the sidebar labels in `astro.config.mjs`, and the texts in
   `src/lib/i18n.ts`.
3. Add it to `HELP_CENTER_LOCALES` in `src/lib/help-urls.ts`, so that **Help →
   Documentation** opens it.
