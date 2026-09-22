# Writing ast-grep Rules

Reference for creating custom ast-grep rules. Intended for AI agents but readable by humans.

## When to Add Rules

Add ast-grep rules when:

- You identify a repeated architectural violation
- ESLint can't express the rule (pattern-based matching needed)
- The pattern has caused bugs or performance issues

## Rule Structure

```yaml
id: rule-name
message: |
  Brief description with examples.

  BAD: example
  GOOD: example
severity: error # or warning
language: Tsx # or TypeScript
files: # Optional: restrict to paths
  - 'src/lib/**/*.ts'
rule:
  pattern: $PATTERN
note: |
  Additional context for developers.
```

## Pattern Syntax

| Syntax    | Meaning            | Example                    |
| --------- | ------------------ | -------------------------- |
| `$VAR`    | Single AST node    | `const $NAME = useStore()` |
| `$$$ARGS` | Zero or more nodes | `function($$$ARGS)`        |
| `$$`      | Anonymous wildcard | `{ $$, field: $VALUE }`    |

## Testing Patterns

Test a pattern against the codebase:

```bash
npx ast-grep run --pattern 'const { $$$PROPS } = useUIStore($$$ARGS)' src/
```

Test a rule file:

```bash
npx ast-grep scan -r .ast-grep/rules/zustand/no-destructure.yml
```

## Example: No Zustand Destructuring

**File:** `.ast-grep/rules/zustand/no-destructure.yml`

```yaml
id: no-destructure-zustand
message: |
  Don't destructure Zustand stores - use selectors instead.

  BAD: const { visible } = useUIStore()
  GOOD: const visible = useUIStore(state => state.visible)
severity: error
language: Tsx
rule:
  any:
    - pattern: const { $$$PROPS } = useUIStore($$$ARGS)
    - pattern: const { $$$PROPS } = usePreferencesStore($$$ARGS)
note: |
  Destructuring subscribes to the entire store, causing unnecessary re-renders.
  See docs/developer/state-management.md for details.
```

## Adding New Stores to Existing Rules

When you add a new Zustand store, update the no-destructure rule:

```yaml
rule:
  any:
    - pattern: const { $$$PROPS } = useUIStore($$$ARGS)
    - pattern: const { $$$PROPS } = useNewStore($$$ARGS) # Add new store
```

## Common Patterns

### Catching hook calls outside hooks directory

```yaml
id: hooks-in-hooks-dir
language: TypeScript
files:
  - 'src/lib/**/*.ts'
rule:
  pattern: export function use$NAME($$$ARGS)
```

### Catching store subscriptions in lib/

```yaml
id: no-store-in-lib
language: TypeScript
files:
  - 'src/lib/**/*.ts'
rule:
  pattern: const $VAR = $STORE(state => $$$SELECTOR)
```

## One rule, one language — TS rules come in pairs

A rule binds to exactly one `language`, and the two TypeScript languages do not
overlap: **`TypeScript` only ever parses `.ts`, `Tsx` only ever parses `.tsx`**.
Listing the other extension under `files:` does nothing — the glob is filtered
against a file set the language never contributed to, so that half is silently
dead. A rule written this way passes `ast:lint` while enforcing nothing over
half the codebase; `no-destructure-zustand` was `Tsx`-only for as long as it
existed, and a Zustand destructure sat in a `.ts` file under a green gate.

So every rule that should cover both extensions exists **twice**, once per
language, with ids differing by a suffix:

| Concern                       | `.tsx` rule                        | `.ts` rule                     |
| ----------------------------- | ---------------------------------- | ------------------------------ |
| Zustand destructuring         | `no-destructure-zustand`           | `no-destructure-zustand-ts`    |
| Naked `invoke()`              | `no-naked-invoke`                  | `no-naked-invoke-ts`           |
| `side` tri-state              | `no-side-boolean-collapse`         | `no-side-boolean-collapse-ts`  |
| Hooks in `lib/`               | `hooks-in-hooks-dir-tsx`           | `hooks-in-hooks-dir`           |
| Store subscriptions in `lib/` | `no-store-subscription-in-lib-tsx` | `no-store-subscription-in-lib` |

Each file's `note:` names its twin. **Change one, change the other**, and give
both a test — the pairing is a convention, not something the tool enforces.

Verify a new rule really covers what you think by putting the violation in a
throwaway `.ts` _and_ `.tsx` file and running `npx ast-grep scan`; both must be
reported. A rule with no test is how this class of bug survives.

## Debugging

**Rules not matching:**

1. Check `language` matches file type (`Tsx` for `.tsx`, `TypeScript` for `.ts`)
   — and that the rule has a twin for the other extension (see above)
2. Test pattern directly with `npx ast-grep run`
3. Verify `files` globs if using path restrictions

**False positives:**

- Add exceptions using `ignores` in rules
- Update `sgconfig.yml` to exclude paths

## Resources

- [Pattern Syntax](https://ast-grep.github.io/guide/pattern-syntax.html)
- [Rule Configuration](https://ast-grep.github.io/reference/yaml.html)
- [Rule Catalog](https://ast-grep.github.io/catalog/)
