import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const LOCALES_DIR = path.join(__dirname, '../locales')
const SRC_DIR = path.join(__dirname, '../src')

// All supported languages based on actual files
const languages = fs
  .readdirSync(LOCALES_DIR)
  .filter(f => f.endsWith('.json'))
  .map(f => f.replace('.json', ''))

console.log(`Detected languages: ${languages.join(', ')}`)

// 1. Gather all keys from all JSON files to find the union of existing keys
const allJsonKeys = new Set()
const jsonObjects = {}

for (const lang of languages) {
  const filePath = path.join(LOCALES_DIR, `${lang}.json`)
  const content = fs.readFileSync(filePath, 'utf-8')
  const obj = JSON.parse(content)
  jsonObjects[lang] = obj
  for (const key of Object.keys(obj)) {
    allJsonKeys.add(key)
  }
}

// 2. Scan source code for potential keys
function walkDir(dir, callback) {
  fs.readdirSync(dir).forEach(f => {
    const dirPath = path.join(dir, f)
    const isDirectory = fs.statSync(dirPath).isDirectory()
    if (isDirectory) {
      walkDir(dirPath, callback)
    } else if (f.endsWith('.ts') || f.endsWith('.tsx')) {
      callback(dirPath)
    }
  })
}

const usedKeysInCode = new Set()
const stringLiteralRegex = /['"`]+([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)['"`]+/g

walkDir(SRC_DIR, filePath => {
  const content = fs.readFileSync(filePath, 'utf-8')
  let match
  while ((match = stringLiteralRegex.exec(content)) !== null) {
    const key = match[1]
    // Exclude basic file extensions or common non-i18n dots if needed,
    // but typically i18n keys are the only ones grouped like this.
    // We'll trust any string with a dot that matches an existing key or looks structurally like a translation.
    usedKeysInCode.add(key)
  }
})

// Also scan for dynamic key prefixes like 'telestration.panel.cat.' or 'commands.group.'
const dynamicPrefixes = new Set()
const prefixRegex = /['"`]+([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+\.)['"`]+/g

walkDir(SRC_DIR, filePath => {
  const content = fs.readFileSync(filePath, 'utf-8')
  let match
  while ((match = prefixRegex.exec(content)) !== null) {
    dynamicPrefixes.add(match[1])
  }
})

const usedKeys = new Set()

for (const key of allJsonKeys) {
  const pluralBase = key.replace(/(_one|_other)$/, '')
  const matchesPrefix = Array.from(dynamicPrefixes).some(p => key.startsWith(p))
  if (
    usedKeysInCode.has(key) ||
    usedKeysInCode.has(pluralBase) ||
    matchesPrefix
  ) {
    usedKeys.add(key)
  }
}

// en.json is the primary source of truth — preserve all keys defined in en.json
if (jsonObjects['en']) {
  for (const key of Object.keys(jsonObjects['en'])) {
    usedKeys.add(key)
  }
}

const keysToDelete = [...allJsonKeys].filter(k => !usedKeys.has(k))
console.log(`\nFound ${keysToDelete.length} unused keys to delete:`)
keysToDelete.forEach(k => console.log(` - ${k}`))

// Determine missing keys across languages
// A key is needed if it's in the "used" set.
// But some used keys might be in English but missing in others.
// We'll use 'en' as the primary source for default text if missing.
const baseLang = jsonObjects['en'] || jsonObjects['zh']

let addedCount = 0

for (const lang of languages) {
  const obj = jsonObjects[lang]
  let modified = false

  // Remove unused
  for (const k of keysToDelete) {
    if (k in obj) {
      Reflect.deleteProperty(obj, k)
      modified = true
    }
  }

  // Add missing (keys that exist in the union of used keys but are missing in this lang)
  for (const k of usedKeys) {
    if (!(k in obj)) {
      if (lang === 'en') continue
      obj[k] = baseLang[k] || `<TODO: ${k}>`
      modified = true
      addedCount++
    }
  }

  if (modified) {
    // Keep structure somewhat, JS Object keys order is preserved but newly added go to the end.
    fs.writeFileSync(
      path.join(LOCALES_DIR, `${lang}.json`),
      JSON.stringify(obj, null, 2) + '\n',
      'utf-8'
    )
    console.log(`Updated ${lang}.json`)
  }
}

console.log(`\nCleanup complete! Added missing keys: ${addedCount}`)
