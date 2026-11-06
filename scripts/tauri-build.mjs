import { run } from '@tauri-apps/cli'

const platform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[
  process.platform
]
if (!platform)
  throw new Error(`Unsupported release platform: ${process.platform}`)

await run([
  'build',
  '--config',
  `src-tauri/bundle-resources/${platform}.json`,
  ...(process.env.TAURI_CONFIG ? ['--config', process.env.TAURI_CONFIG] : []),
  ...process.argv.slice(2),
])
