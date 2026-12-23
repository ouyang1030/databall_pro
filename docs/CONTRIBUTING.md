# Contributing

Set up the project as described in the [README](../README.md#development), and read the
[developer doc](./developer/README.md) for the part you change.

1. Branch from `main`.
2. Make one change, with tests for its logic.
3. Run `npm run check:all` and `npm run test:all`. Both must pass. CI repeats them on Linux.
4. Open a pull request that says what changes for the user, and why.

Use `npm`, not `pnpm` or `yarn`.

## What a change includes

| If you change                | Also                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| Text in the app              | Add it to all eight `locales/*.json` files ([guide](./developer/i18n-patterns.md))                    |
| A Tauri command              | Allow it in `permissions/`, then run `npm run rust:bindings` ([guide](./developer/tauri-commands.md)) |
| The database                 | Add a migration ([guide](./developer/data-persistence.md))                                            |
| What users see or do         | Update the [Help Center](../docs-site/README.md) in English, German and Chinese                       |
| A pattern described in a doc | Update that doc ([guide](./developer/writing-docs.md))                                                |

Discuss changes to the database schema, window sync or app shutdown before you start.
They are hard to take back once a version has shipped.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/), with the feature as the
scope:

```
feat(timeline): filter annotations by team
fix(codewindow): keep the layout when saving fails
docs: how to import a FIFA timeline
```

By contributing, you agree that your work is licensed under the project's
[license](../LICENSE.md).
