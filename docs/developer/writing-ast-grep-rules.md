# Writing ast-grep Rules

Add a rule when the same mistake against the app's design keeps coming back and ESLint
cannot express it. Rules are in `.ast-grep/rules/`, their tests in `.ast-grep/test/`.

## A rule

From `.ast-grep/rules/zustand/no-destructure.yml`:

```yaml
id: no-destructure-zustand
message: |
  Never destructure from Zustand stores. Use selector syntax instead.
severity: error
language: Tsx
rule:
  pattern: const { $$$PROPS } = $STORE($$$ARGS)
constraints:
  STORE:
    regex: '^use[A-Z][A-Za-z]*Store$'
files:
  - 'src/**/*.tsx'
```

| In a pattern | Matches                                 |
| ------------ | --------------------------------------- |
| `$NAME`      | One node, usable again in `constraints` |
| `$$$NAMES`   | Any number of nodes, also none          |

A name stands for a whole node, so `use$NAME` matches nothing. Match `$HOOK` and restrict
it with `constraints`, as `architecture/hooks-in-hooks-dir.yml` does. The regex above also
covers stores that do not exist yet.

Exceptions go under `ignores` in the rule.

## TypeScript rules come in pairs

A rule has one `language`, and `TypeScript` reads only `.ts` files, `Tsx` only `.tsx`.
Listing the other extension under `files` has no effect and gives no error, so a rule can
pass while it checks half of the code. A Zustand store was destructured in a `.ts` file
for a long time that way.

So every such rule exists twice, and the ids differ by a suffix:

| Concern                       | `.tsx`                             | `.ts`                          |
| ----------------------------- | ---------------------------------- | ------------------------------ |
| Zustand destructuring         | `no-destructure-zustand`           | `no-destructure-zustand-ts`    |
| `invoke()`                    | `no-naked-invoke`                  | `no-naked-invoke-ts`           |
| `side` has three values       | `no-side-boolean-collapse`         | `no-side-boolean-collapse-ts`  |
| Hooks in `lib/`               | `hooks-in-hooks-dir-tsx`           | `hooks-in-hooks-dir`           |
| Store subscriptions in `lib/` | `no-store-subscription-in-lib-tsx` | `no-store-subscription-in-lib` |

Change both, and test both. Nothing enforces the pairing.

## Try it

```bash
npx ast-grep run --lang tsx --pattern 'const { $$$P } = useUIStore($$$A)' src/
npx ast-grep scan -r .ast-grep/rules/zustand/no-destructure.yml
npm run ast:test
```

Put the mistake into a temporary `.ts` and a `.tsx` file as well, and check that
`npm run ast:lint` reports both.

See the [ast-grep documentation](https://ast-grep.github.io/guide/pattern-syntax.html).
