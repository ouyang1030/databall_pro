import { chmodSync, copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { basename, resolve } from 'node:path'

function argument(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const artifactArgument = argument('--artifact')
const destinationArgument = argument('--destination')

if (!artifactArgument || !destinationArgument) {
  throw new Error(
    'Usage: node scripts/install-ffmpeg-artifact.mjs --artifact <directory> --destination <directory>'
  )
}

const artifact = resolve(artifactArgument)
const destination = resolve(destinationArgument)
const executableName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
const sourceExecutable = resolve(artifact, executableName)
const destinationExecutable = resolve(destination, executableName)

mkdirSync(destination, { recursive: true })
rmSync(resolve(destination, 'licenses'), { recursive: true, force: true })
copyFileSync(sourceExecutable, destinationExecutable)
cpSync(resolve(artifact, 'licenses'), resolve(destination, 'licenses'), {
  recursive: true,
})

if (process.platform !== 'win32') chmodSync(destinationExecutable, 0o755)

process.stdout.write(
  `Installed ${basename(sourceExecutable)} and licenses into ${destination}\n`
)
