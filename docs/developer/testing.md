# Testing

```bash
npm run test:all       # Vitest and cargo test
npm run test           # Vitest in watch mode
npm run test:run       # Vitest once
npm run rust:test      # cargo test
```

`npm run check:all` runs the [static checks](./static-analysis.md), not the tests. Read
the exit code, not only the summary: Vitest can report that every test passed and still
fail, because an error was thrown outside of a test.

Test what the code does for the user, not how it is built.

## TypeScript

A test sits beside its file, as `<name>.test.ts(x)`. For components, import from
`@/test/test-utils`: its `render` adds the query client, the translations and a theme.

```typescript
import { vi } from 'vitest'
import { render, screen } from '@/test/test-utils'
import { commands } from '@/lib/tauri-bindings'

test('says when a project has no annotations', async () => {
  vi.mocked(commands.getProjectAnnotations).mockResolvedValue({
    status: 'ok',
    data: [],
  })
  render(<MyPanel />)
  expect(await screen.findByText('No annotations yet')).toBeInTheDocument()
})
```

- **Commands.** `src/test/setup.ts` replaces `@/lib/tauri-bindings`, so nothing reaches
  Tauri. A command that is not listed there is `undefined`; add new ones with a harmless
  answer.
- **Sample data.** `src/test/mocks.ts` has a project, an annotation and provider data.
- **Stores.** Set the state with `useProjectStore.setState({ … })` in `beforeEach`, call
  actions through `getState()`, and check the state afterwards. Stores keep their state
  between the tests of a file.

## Rust

Unit tests sit in the module, integration tests in `src-tauri/tests/`. Use `tempfile` for
files and databases. The FFmpeg tests need an FFmpeg, and use the one in
`DATABALLPRO_FFMPEG` if it is set.

Tests marked `#[ignore]` need something that is not in the repository: licensed match
data, the model weights or a video. The reason in the attribute says what. Run one with

```bash
cd src-tauri && cargo test --release <name> -- --ignored --nocapture
```
