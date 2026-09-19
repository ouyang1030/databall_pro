import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

// The FFmpeg cache in build-ffmpeg.yml is keyed by its build inputs, not by
// what it holds. A truncated restore, or an entry saved by any other run on
// main, would still pass the capability checks in verify-ffmpeg.mjs and go on
// to be signed. `record` writes the package digest beside the package when it
// is built; `check` holds every restored package to that digest.

function argument(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const mode = argument('--mode')
const artifactArgument = argument('--artifact')
const binaryArgument = argument('--binary')

if (
  !['record', 'check'].includes(mode) ||
  !artifactArgument ||
  !binaryArgument
) {
  throw new Error(
    'Usage: node scripts/ffmpeg-checksum.mjs --mode <record|check> --artifact <directory> --binary <ffmpeg|ffmpeg.exe>'
  )
}

const artifact = resolve(artifactArgument)
const binaryPath = resolve(artifact, 'package', binaryArgument)
const checksumPath = resolve(artifact, `${binaryArgument}.sha256`)

function digestOf(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function summarize(line) {
  process.stdout.write(`${line}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`)
  }
}

const actual = digestOf(binaryPath)

if (mode === 'record') {
  writeFileSync(checksumPath, `${actual}  ${binaryArgument}\n`)
  summarize(`Built ${basename(binaryPath)} sha256 \`${actual}\``)
} else {
  const expected = readFileSync(checksumPath, 'utf8').trim().split(/\s+/)[0]
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(`${checksumPath} does not hold a sha256 digest`)
  }
  if (expected !== actual) {
    throw new Error(
      `Restored ${basename(binaryPath)} does not match its recorded digest\n` +
        `  recorded: ${expected}\n  actual:   ${actual}\n` +
        'Delete the cache entry and rebuild it from main.'
    )
  }
  summarize(`Restored ${basename(binaryPath)} sha256 \`${actual}\` (matches)`)
}
