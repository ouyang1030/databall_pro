# Static Analysis

| Tool        | Checks                                        | Command                  | Part of      |
| ----------- | --------------------------------------------- | ------------------------ | ------------ |
| TypeScript  | Types                                         | `npm run typecheck`      | `check:fe`   |
| ESLint      | Code style, hooks, the React Compiler's rules | `npm run lint`           | `check:fe`   |
| ast-grep    | The app's own rules, below                    | `npm run ast:lint`       | `check:fe`   |
| Prettier    | Formatting                                    | `npm run format:check`   | `check:fe`   |
| ast-grep    | The tests of those rules                      | `npm run ast:test`       | `check:all`  |
| `cargo fmt` | Rust formatting                               | `npm run rust:fmt:check` | `check:rust` |
| clippy      | Rust, tests included                          | `npm run rust:clippy`    | `check:rust` |
| knip        | Unused code                                   | `npm run knip`           | Run by hand  |
| jscpd       | Repeated code                                 | `npm run jscpd`          | Run by hand  |

```bash
npm run check:fe     # while you work on the frontend
npm run check:rust   # while you work on Rust
npm run check:all    # before every commit, together with npm run test:all
npm run fix:all      # fixes what the tools can fix themselves
```

CI runs the same checks and the tests on Linux, for every push and pull request to
`main`. Its clippy leaves out test code, so a warning there appears only on your computer.

The settings of knip and jscpd are not in the repository, so a fresh clone runs both with
their defaults.

## The app's own rules

| Rule                                            | Why                                                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| No destructuring of a Zustand store             | It subscribes to the whole store. See [state-management.md](./state-management.md#read-a-store) |
| No store subscription and no hook in `src/lib/` | `lib/` runs outside React                                                                       |
| No `invoke()`                                   | Use the typed [`commands`](./tauri-commands.md)                                                 |
| No database `State` in an async command         | It would block the runtime. See [tauri-commands.md](./tauri-commands.md#where-a-command-runs)   |
| No reduction of `side` to two values            | It has three. See [tracking-data.md](./tracking-data.md#side-is-three-state-and-stays-that-way) |

To add one, see [writing-ast-grep-rules.md](./writing-ast-grep-rules.md).

## React Compiler

It memoizes components and values at build time. Add `useMemo`, `useCallback` or
`React.memo` only to keep an effect's dependency the same. ESLint reports code that the
compiler cannot handle; change the code instead of switching the rule off.
