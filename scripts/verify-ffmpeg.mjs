import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const policy = JSON.parse(
  readFileSync(resolve(root, 'config/ffmpeg-release-policy.json'), 'utf8')
)
const tauriConfig = JSON.parse(
  readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8')
)

function argument(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const configuredPath = argument('--path') ?? process.env.DATABALLPRO_FFMPEG

if (!configuredPath) {
  throw new Error(
    'Provide the release artifact explicitly: npm run verify:ffmpeg -- --path /absolute/path/to/ffmpeg'
  )
}

const ffmpegPath = resolve(configuredPath)

function execute(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    // objdump lists every function of the Windows binary: more than 4 MB.
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  })
}

function query(...args) {
  return execute(ffmpegPath, args)
}

function parseVersion(output) {
  return output.match(/^ffmpeg version\s+(\S+)/m)?.[1]
}

function parseFlagTable(output) {
  const names = new Set()
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z.]{1,8})\s+(\S+)/)
    if (match) names.add(match[2])
  }
  return names
}

function parseNameList(output) {
  return new Set(
    output
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(
        line =>
          line &&
          !line.endsWith(':') &&
          !/\s/.test(line) &&
          /^[A-Za-z0-9_.+-]+$/.test(line)
      )
  )
}

function inspectArchitecture(host) {
  if (host === 'darwin-arm64') {
    const architectures = execute('lipo', ['-archs', ffmpegPath]).trim()
    return {
      evidence: architectures,
      valid: architectures.split(/\s+/).includes('arm64'),
    }
  }

  if (host === 'linux-x64') {
    const description = execute('file', ['-b', ffmpegPath]).trim()
    return {
      evidence: description,
      valid: /ELF 64-bit.*x86-64/i.test(description),
    }
  }

  if (host === 'win32-x64') {
    const description = execute('objdump', ['-f', ffmpegPath]).trim()
    return {
      evidence: description,
      valid: /(pei-x86-64|i386:x86-64)/i.test(description),
    }
  }

  return { evidence: 'unsupported host', valid: false }
}

function inspectMacosDependencies() {
  const output = execute('otool', ['-L', ffmpegPath])
  const dependencies = output
    .split(/\r?\n/)
    .slice(1)
    .map(line => line.trim().split(/\s+\(/)[0])
    .filter(Boolean)
  const invalid = dependencies.filter(
    dependency =>
      !dependency.startsWith('/System/Library/') &&
      !dependency.startsWith('/usr/lib/')
  )
  return { dependencies, invalid, evidence: output.trim() }
}

function inspectLinuxDependencies() {
  let output
  try {
    output = execute('ldd', [ffmpegPath])
  } catch (error) {
    const combined = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim()
    if (/not a dynamic executable|statically linked/i.test(combined)) {
      return { dependencies: [], invalid: [], evidence: combined }
    }
    throw error
  }

  const dependencies = new Set()
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim()
    const mapped = trimmed.match(/^([^\s]+)\s+=>/i)?.[1]
    const direct = trimmed.match(/^\/?(?:lib|usr\/lib)[^\s/]*\/([^\s]+)/i)?.[1]
    const virtual = trimmed.match(/^(linux-vdso\.so\.1)/i)?.[1]
    const loader = trimmed.match(/\/(ld-linux-x86-64\.so\.2)/i)?.[1]
    const name = mapped ?? direct ?? virtual ?? loader
    if (name) dependencies.add(basename(name).toLowerCase())
  }

  const allowed = new Set(
    policy.allowedDynamicDependencies['linux-x64'].map(name =>
      name.toLowerCase()
    )
  )
  const names = [...dependencies].sort()
  return {
    dependencies: names,
    invalid: names.filter(name => !allowed.has(name)),
    evidence: output.trim(),
  }
}

function inspectWindowsDependencies() {
  const output = execute('objdump', ['-p', ffmpegPath])
  const dependencies = [...output.matchAll(/DLL Name:\s*(\S+)/gi)]
    .map(match => match[1].toLowerCase())
    .sort()
  const allowed = new Set(
    policy.allowedDynamicDependencies['win32-x64'].map(name =>
      name.toLowerCase()
    )
  )
  return {
    dependencies,
    invalid: dependencies.filter(
      name =>
        !allowed.has(name) &&
        !/^(?:api|ext)-ms-win-[a-z0-9-]+\.dll$/i.test(name)
    ),
    evidence: output.trim(),
  }
}

function inspectDependencies(host) {
  if (host === 'darwin-arm64') return inspectMacosDependencies()
  if (host === 'linux-x64') return inspectLinuxDependencies()
  if (host === 'win32-x64') return inspectWindowsDependencies()
  return {
    dependencies: [],
    invalid: ['dependency audit is unavailable for this host'],
    evidence: '',
  }
}

function inspectMacosMinimumVersion(host) {
  if (host !== 'darwin-arm64') return null
  const output = execute('vtool', ['-show-build', ffmpegPath])
  const minimum = output.match(/^\s*minos\s+(\S+)/m)?.[1]
  return { minimum, evidence: output.trim() }
}

function compareVersions(left, right) {
  const leftParts = left.split('.').map(Number)
  const rightParts = right.split('.').map(Number)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

const versionOutput = query('-version')
const version = parseVersion(versionOutput)
const configuration = versionOutput.match(/^configuration:\s*(.*)$/m)?.[1]
const host = `${process.platform}-${process.arch}`
const available = {
  encoders: parseFlagTable(query('-hide_banner', '-encoders')),
  decoders: parseFlagTable(query('-hide_banner', '-decoders')),
  filters: parseFlagTable(query('-hide_banner', '-filters')),
  muxers: parseFlagTable(query('-hide_banner', '-muxers')),
  protocols: parseNameList(query('-hide_banner', '-protocols')),
}
const architecture = inspectArchitecture(host)
const linkage = inspectDependencies(host)
const macosDeployment = inspectMacosMinimumVersion(host)
const applicationMinimumMacos = tauriConfig.bundle.macOS.minimumSystemVersion

const failures = []
if (version !== policy.version) {
  failures.push(
    `version: expected ${policy.version}, found ${version ?? 'unknown'}`
  )
}
if (!policy.supportedHosts.includes(host)) {
  failures.push(`host architecture is not approved: ${host}`)
}
if (!architecture.valid) {
  failures.push(`binary architecture does not match ${host}`)
}
if (linkage.invalid.length) {
  failures.push(
    `non-system dynamic dependencies: ${linkage.invalid.join(', ')}`
  )
}
if (
  macosDeployment &&
  (!macosDeployment.minimum ||
    compareVersions(macosDeployment.minimum, applicationMinimumMacos) > 0)
) {
  failures.push(
    `macOS deployment target ${macosDeployment.minimum ?? 'unknown'} exceeds application minimum ${applicationMinimumMacos}`
  )
}
const requirements = [
  ...Object.entries(policy.required),
  ['encoders', policy.hardwareEncoders[host] ?? []],
]
for (const [kind, required] of requirements) {
  for (const name of required) {
    if (!available[kind].has(name)) failures.push(`missing ${kind}: ${name}`)
  }
}

if (failures.length) {
  process.stderr.write(`FFmpeg release verification failed for ${ffmpegPath}\n`)
  for (const failure of failures) process.stderr.write(`- ${failure}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(
    [
      `FFmpeg release artifact verified: ${ffmpegPath}`,
      `release=${policy.version} "${policy.codename}" (${policy.released})`,
      `host=${host}`,
      `source=${policy.sourceUrl}`,
      `sourceSha256=${policy.sourceSha256}`,
      `signingKeyFingerprint=${policy.signingKeyFingerprint}`,
      `minimumMacosVersion=${macosDeployment?.minimum ?? 'n/a'} (application allows ${applicationMinimumMacos})`,
      `dynamicDependencies=${linkage.dependencies.join(',') || '<none>'}`,
      `configuration=${configuration ?? '<not reported>'}`,
    ].join('\n') + '\n'
  )
}
