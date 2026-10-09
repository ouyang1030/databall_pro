# Internationalization (i18n)

## Overview

This app uses [react-i18next](https://react.i18next.com/) for internationalization. All user-facing strings, including native menus, are translated from a single source of truth in JSON translation files.

### Key Design Decisions

- **react-i18next**: Industry-standard React i18n library with excellent TypeScript support
- **JSON translation files**: Simple, portable format stored in `/locales/`
- **JavaScript-based native menus**: Menus are built from JavaScript (not Rust) to use the same translation system
- **RTL support**: CSS uses logical properties for automatic RTL layout

## Architecture

```
/locales/
├── en.json              # English (default and key source)
├── zh.json              # Simplified Chinese
├── de.json              # German
├── fr.json              # French
├── es.json              # Spanish
├── ja.json              # Japanese
├── ko.json              # Korean
└── ar.json              # Arabic (RTL)

/src/i18n/
├── config.ts            # i18next configuration
├── i18n.d.ts            # TypeScript type definitions
├── language-init.ts     # System locale detection
└── index.ts             # Exports
```

## Adding New Translatable Strings

### Step 1: Add to Translation File

Add your string to `/locales/en.json`:

```json
{
  "myFeature.title": "My Feature",
  "myFeature.description": "This is my feature description",
  "myFeature.button.save": "Save Changes"
}
```

### Step 2: Use in React Components

```typescript
import { useTranslation } from 'react-i18next'

function MyComponent() {
  const { t } = useTranslation()

  return (
    <div>
      <h1>{t('myFeature.title')}</h1>
      <p>{t('myFeature.description')}</p>
      <button>{t('myFeature.button.save')}</button>
    </div>
  )
}
```

### Step 3: Add to Other Languages

Add translated values for the same keys to all eight registered language files.
Keep interpolation variables such as `{{from}}`, `{{to}}`, and `{{tag}}`
unchanged. `availableLanguages` in `src/i18n/config.ts` is the runtime language
catalog; English fallback can hide missing translations during manual testing.

`npm run i18n:sync` reconciles keys and copies English into missing entries;
translate those entries before considering a language complete. It also removes
unused non-English-only keys, so review its diff when using it.

Code Window tooltips use `codeWindow.*`, including recording and resize hints.
Timeline replacement actions, unsaved previews, errors, connection feedback,
and Enter/Esc instructions use `timeline.retag.*`. Keep action labels and
keyboard instructions consistent across these states.
`annotationStore.retagAnnotation` logs backend/IPC details and translates
structured error types: Validation becomes a tag-conflict prompt, NotFound a
missing-label prompt, and other failures the save-failure message. Do not display
raw backend English as the replacement status or match localized message text.

The help center currently has English, Simplified Chinese (`zh-cn`), and German
pages. Update the matching annotation guides and keyboard reference in
`docs-site/src/content/docs/` whenever an interaction changes, using the labels
from the corresponding application locale.

**Help > Documentation** opens the help center in the app's language through
`helpCenterUrl` (`src/lib/help-urls.ts`); languages without a translation fall
back to English. A new help-center locale must be added to
`HELP_CENTER_LOCALES` as well as to `docs-site/astro.config.mjs`.

## Key Naming Conventions

Use dot notation to organize keys by feature/component:

| Pattern                   | Example                                 | Use Case                |
| ------------------------- | --------------------------------------- | ----------------------- |
| `feature.element`         | `preferences.title`                     | Simple feature strings  |
| `feature.section.element` | `preferences.general.keyboardShortcuts` | Nested sections         |
| `feature.action.verb`     | `commands.openPreferences.label`        | Action labels           |
| `common.word`             | `common.enabled`                        | Shared/reusable strings |
| `toast.type.key`          | `toast.success.preferencesSaved`        | Toast notifications     |
| `menu.item`               | `menu.quit`                             | Native menu items       |

### Naming Rules

1. **Use camelCase** for multi-word segments: `keyboardShortcuts`, not `keyboard-shortcuts`
2. **Be specific**: `preferences.appearance.colorTheme`, not `theme`
3. **Group related strings**: All preference strings under `preferences.*`
4. **Use consistent suffixes**: `.label`, `.description`, `.placeholder` for form elements

## Interpolation

Pass dynamic values using double curly braces:

### Translation File

```json
{
  "menu.about": "About {{appName}}",
  "toast.error.windowCloseFailed": "Failed to close window: {{message}}"
}
```

### Usage

```typescript
t('menu.about', { appName: 'My App' })
// Output: "About My App"

t('toast.error.windowCloseFailed', { message: 'Permission denied' })
// Output: "Failed to close window: Permission denied"
```

## Pluralization

i18next supports pluralization with `_one`, `_other` suffixes:

### Translation File

```json
{
  "items.count_one": "{{count}} item",
  "items.count_other": "{{count}} items"
}
```

### Usage

```typescript
t('items.count', { count: 1 }) // "1 item"
t('items.count', { count: 5 }) // "5 items"
```

## Adding a New Language

### Step 1: Create Translation File

Copy `/locales/en.json` to `/locales/[lang].json` and translate all strings.

### Step 2: Register in Config

Update `/src/i18n/config.ts`:

```typescript
import en from '../../locales/en.json'
import ar from '../../locales/ar.json'
import es from '../../locales/es.json' // NEW

const resources = {
  en: { translation: en },
  ar: { translation: ar },
  es: { translation: es }, // NEW
}
```

### Step 3: Add RTL Support (if applicable)

If the language is RTL, add it to the `rtlLanguages` array:

```typescript
const rtlLanguages = ['ar', 'he', 'fa', 'ur'] // Add your RTL language
```

## RTL Language Support

### Automatic Direction Switching

The i18n config automatically updates `document.documentElement.dir` when the language changes:

```typescript
// In /src/i18n/config.ts
i18n.on('languageChanged', lng => {
  const dir = rtlLanguages.includes(lng) ? 'rtl' : 'ltr'
  document.documentElement.dir = dir
  document.documentElement.lang = lng
})
```

### CSS Logical Properties

Use CSS logical properties instead of physical properties for automatic RTL support:

| Physical (avoid) | Logical (use)                         |
| ---------------- | ------------------------------------- |
| `left`           | `start` or `inset-inline-start`       |
| `right`          | `end` or `inset-inline-end`           |
| `margin-left`    | `margin-inline-start` or `ms-*`       |
| `margin-right`   | `margin-inline-end` or `me-*`         |
| `padding-left`   | `padding-inline-start` or `ps-*`      |
| `padding-right`  | `padding-inline-end` or `pe-*`        |
| `text-left`      | `text-start`                          |
| `text-right`     | `text-end`                            |
| `border-left`    | `border-s-*` or `border-inline-start` |
| `border-right`   | `border-e-*` or `border-inline-end`   |

### Example

```tsx
// ❌ BAD: Physical properties break in RTL
<div className="text-left pl-4 mr-2">

// ✅ GOOD: Logical properties work in both LTR and RTL
<div className="text-start ps-4 me-2">
```

## Native Menus

Native menus are built from JavaScript to use the same i18n system as React components.

### Menu Builder Location

See `/src/lib/menu.ts` for the menu builder implementation.

### Adding Menu Items

```typescript
import i18n from '@/i18n/config'

export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)

  const myItem = await MenuItem.new({
    id: 'my-action',
    text: t('menu.myAction'),
    action: handleMyAction,
  })

  // ... add to submenu
}
```

### Automatic Menu Rebuild

Menus are automatically rebuilt when the language changes:

```typescript
// In /src/lib/menu.ts
export function setupMenuLanguageListener(): void {
  i18n.on('languageChanged', async () => {
    await buildAppMenu()
  })
}
```

## System Locale Detection

On app startup, the language is initialized based on:

1. **User's saved preference** (if set in preferences)
2. **System locale** (if we have translations for it)
3. **English** (fallback)

See `/src/i18n/language-init.ts` for the implementation.

## Language Selector

The language selector in Preferences > Appearance allows users to change the language:

```typescript
import { availableLanguages } from '@/i18n/config'
import { useTranslation } from 'react-i18next'

function LanguageSelector() {
  const { i18n } = useTranslation()

  const handleChange = async (lang: string) => {
    await i18n.changeLanguage(lang)
    // Save to preferences...
  }

  return (
    <Select value={i18n.language} onValueChange={handleChange}>
      {availableLanguages.map(lang => (
        <SelectItem key={lang} value={lang}>
          {lang.toUpperCase()}
        </SelectItem>
      ))}
    </Select>
  )
}
```

## TypeScript Support

The `i18n.d.ts` file provides type-safe translation keys:

```typescript
// Type errors if key doesn't exist in en.json
t('nonexistent.key') // TypeScript error

// Autocomplete works for valid keys
t('preferences.title') // ✅ Works
```

## Using Translations Outside React

For non-React contexts (like menu building), import i18n directly:

```typescript
import i18n from '@/i18n/config'

// Get the t function
const t = i18n.t.bind(i18n)
const text = t('menu.about', { appName: 'My App' })

// Or use i18n directly
const currentLanguage = i18n.language
await i18n.changeLanguage('ar')
```

## Testing with RTL

To test RTL layout:

1. Open Preferences > Appearance
2. Change language to Arabic (ar)
3. Verify layout mirrors correctly
4. Check all text alignment uses logical properties

### Analysis quality warnings

Provider QC reports have a required `warnings` array of `{ code, params }`.
The analysis UI translates each entry through `analysis.dataQuality.warning.*`.
There is no parallel English text, index matching, or legacy-report fallback.
Add the corresponding key in all eight languages when adding a QC check.
General import diagnostics remain separate from the structured QC warnings.
