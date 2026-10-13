# Static Analysis

All static analysis tools configured in this app and how to use them.

## Quick Reference

| Tool           | Purpose                  | Command                  | In check:all       |
| -------------- | ------------------------ | ------------------------ | ------------------ |
| TypeScript     | Type checking            | `npm run typecheck`      | Yes (`check:fe`)   |
| ESLint         | Syntax, style, TS rules  | `npm run lint`           | Yes (`check:fe`)   |
| Prettier       | Code formatting          | `npm run format:check`   | Yes (`check:fe`)   |
| ast-grep       | Architecture patterns    | `npm run ast:lint`       | Yes (`check:fe`)   |
| ast-grep tests | The rules' own tests     | `npm run ast:test`       | Yes (`check:all`)  |
| React Compiler | Automatic memoization    | Build-time               | Yes                |
| cargo fmt      | Rust formatting          | `npm run rust:fmt:check` | Yes (`check:rust`) |
| clippy         | Rust linting             | `npm run rust:clippy`    | Yes (`check:rust`) |
| Vitest         | Frontend tests           | `npm run test:run`       | No (`test:all`)    |
| cargo test     | Rust tests               | `npm run rust:test`      | No (`test:all`)    |
| knip           | Unused code detection    | `npm run knip`           | No                 |
| jscpd          | Duplicate code detection | `npm run jscpd`          | No                 |

## Running All Checks

```bash
npm run check:fe     # Fast frontend static gates (typecheck + lint + ast:lint + format:check)
npm run check:rust   # Rust static gates (cargo fmt --check + clippy)
npm run check:all    # Must pass before commits — check:fe + ast:test + check:rust
npm run test:all     # Vitest + cargo test
npm run fix:all      # Auto-fix what can be fixed
```

`check:all` combines `check:fe`, `ast:test`, and `check:rust`. Use `check:fe` or `check:rust` for fast iteration within one boundary, and run `npm run check:all` plus `npm run test:all` before finishing changes.

## Tool Details

### ESLint

Handles syntax, style, and TypeScript-specific rules.

```bash
npm run lint        # Check for issues
npm run lint:fix    # Auto-fix issues
```

Configuration in `eslint.config.js`.

### Prettier

Consistent code formatting.

```bash
npm run format:check   # Check formatting
npm run format         # Fix formatting
```

Configuration in `prettier.config.js`.

### ast-grep

Enforces architectural patterns ESLint can't detect. Catches violations like Zustand destructuring and hooks in wrong directories.

```bash
npm run ast:lint    # Scan for violations
npm run ast:fix     # Auto-fix where possible
```

**Key rules:**

- No Zustand destructuring (causes render cascades)
- Hooks must be in `hooks/` directory
- No store subscriptions in `lib/`
- No `invoke()` outside the generated bindings — use typed `commands.*`
- No database `State<'_, …>` in an async Tauri command
- No boolean collapse of `PlayerPosition.side`, which is three-state
  (see [tracking-data.md](./tracking-data.md#side-is-three-state-and-stays-that-way))

See [writing-ast-grep-rules.md](./writing-ast-grep-rules.md) for creating new rules.

### React Compiler

Handles memoization automatically at build time. You do **not** need to manually add:

- `useMemo` for computed values
- `useCallback` for function references
- `React.memo` for components

The compiler analyzes code and adds memoization where beneficial.

**Note:** The `getState()` pattern is still critical - it avoids store subscriptions, not memoization. See [state-management.md](./state-management.md).

### Rust Tooling

```bash
npm run rust:fmt:check   # Check formatting
npm run rust:fmt         # Fix formatting
npm run rust:clippy      # Lint with clippy
npm run rust:clippy:fix  # Auto-fix clippy warnings
npm run rust:test        # Run Rust tests
```

### knip (Periodic Cleanup)

Detects unused exports, dependencies, and files. Not in `check:all` - use periodically.

```bash
npm run knip
```

### jscpd (Periodic Cleanup)

Detects duplicated code blocks. Not in `check:all` - use periodically.

```bash
npm run jscpd
```

## CI Integration

`check:all` runs in CI. Ensure it passes locally before pushing:

```bash
npm run check:all
```

## Adding New Rules

**ESLint:** Add rules to `eslint.config.js`

**ast-grep:** Create YAML files in `.ast-grep/rules/`. See [writing-ast-grep-rules.md](./writing-ast-grep-rules.md).

**Prettier:** Modify `prettier.config.js`
