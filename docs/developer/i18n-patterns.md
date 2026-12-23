# Translations

The app speaks eight languages: English, Chinese, German, French, Spanish, Japanese,
Korean and Arabic. Every text the user sees comes from `/locales/<language>.json`, the
native menus included, through [react-i18next](https://react.i18next.com/).

## Add a text

1. Add the key to **all eight** files:

   ```json
   "projectSettings.saveFailed": "Failed to save settings: {{message}}"
   ```

   `npm run i18n:sync` copies missing keys from English into the other files; translate
   them. It also removes keys that `en.json` does not have, so read its diff.

2. Use it:

   ```tsx
   const { t } = useTranslation()
   toast.error(t('projectSettings.saveFailed', { message }))
   ```

   Outside React, import `i18n` from `@/i18n/config` and call `i18n.t(…)`.

Keys are not type-checked. A missing key compiles, and the app shows the key itself. If
only a translation is missing, the English text appears, which is easy to overlook.

## Keys

Keys are flat, in camelCase, and grouped by feature:

| Pattern                 | Example                          |
| ----------------------- | -------------------------------- |
| `feature.element`       | `timeline.annotationDeleted`     |
| `feature.part.element`  | `analysis.dataQuality.title`     |
| `common.word`           | `common.cancel`                  |
| `menu.item`             | `menu.quit`                      |
| `commands.<name>.label` | `commands.openPreferences.label` |

- Keep variables such as `{{message}}` the same in every language.
- Write sentences that work for one and for many. No file has plural forms (`_one`,
  `_other`), and `i18n:sync` deletes those that only another language needs.
- An error from Rust is English and meant for the log. Choose the text by
  `error.type`, as `annotationStore.retagAnnotation` does, and never by the message.
- Warnings about imported data arrive as `{ code, params }` and are translated through
  `analysis.dataQuality.warning.<code>`. A new check needs its text in all eight files.

## Right to left

Arabic turns the layout around: `src/i18n/config.ts` sets `dir` on the page. Use the
logical classes, which follow it:

| Instead of               | Use                     |
| ------------------------ | ----------------------- |
| `ml-` `mr-` `pl-` `pr-`  | `ms-` `me-` `ps-` `pe-` |
| `left-` `right-`         | `start-` `end-`         |
| `text-left` `text-right` | `text-start` `text-end` |
| `border-l` `border-r`    | `border-s` `border-e`   |

Set the app to Arabic to check a new layout.

## The chosen language

At startup, `src/i18n/language-init.ts` takes the saved language, else the system's, else
English. In a component, read it with `useCurrentLanguage()` and change it with
`useSetLanguage()`, which also saves it (`src/hooks/use-language.ts`). Reading
`i18n.language` while rendering does not work: the React Compiler keeps the first value.

A change reaches the other windows as `cross:language-changed`, and the menus are built
again.

## Add a language

1. Translate a copy of `locales/en.json`.
2. Register it in `src/i18n/config.ts`, and in `rtlLanguages` there if it is written from
   right to left.
3. Add its name to the list in `src/components/PreferencesDialog.tsx` and to `LANG_NAMES`
   in `src/lib/menu.ts`.

## Help centre

The help centre is written in English, Chinese and German, and names buttons as the app
does. When you change a text that it mentions, change its pages in
`docs-site/src/content/docs/` too. **Help > Documentation** opens the page in the app's
language; a new help language goes into `HELP_CENTER_LOCALES` (`src/lib/help-urls.ts`) and
`docs-site/astro.config.mjs`.
