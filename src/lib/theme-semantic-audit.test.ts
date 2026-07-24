import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SOURCE_ROOT = join(process.cwd(), 'src')
const FIXED_NEUTRAL_UTILITY =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:zinc|gray|slate|neutral)-\d+\b/

function productionTsxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return productionTsxFiles(path)
    if (
      !entry.name.endsWith('.tsx') ||
      entry.name.includes('.test.') ||
      entry.name.includes('.spec.')
    ) {
      return []
    }
    return [path]
  })
}

describe('semantic theme migration', () => {
  it('defines every desktop token for both Light and Dark', () => {
    const themeCss = readFileSync(
      join(SOURCE_ROOT, 'theme-variables.css'),
      'utf8'
    )
    const tokens = [
      'app-chrome',
      'workspace',
      'panel',
      'panel-raised',
      'panel-hover',
      'panel-active',
      'divider-strong',
      'foreground-subtle',
      'media-overlay',
      'media-overlay-foreground',
    ]

    for (const token of tokens) {
      expect(themeCss.match(new RegExp(`--${token}:`, 'g'))).toHaveLength(2)
      expect(themeCss).toContain(`--color-${token}: var(--${token});`)
    }
  })

  it('keeps fixed neutral palette utilities out of production TSX', () => {
    const offenders = productionTsxFiles(SOURCE_ROOT).filter(path =>
      FIXED_NEUTRAL_UTILITY.test(readFileSync(path, 'utf8'))
    )

    expect(offenders).toEqual([])
  })

  it.each([
    ['components/layout/AppHeader.tsx', 'bg-panel'],
    ['features/timeline/components/TimelinePanel.tsx', 'bg-workspace'],
    [
      'features/telestration/components/TelestrationPanel.tsx',
      'bg-media-overlay',
    ],
    ['features/analysis/components/DataQualityDialog.tsx', 'bg-panel'],
  ])('uses semantic surfaces in %s', (relativePath, semanticClass) => {
    const source = readFileSync(join(SOURCE_ROOT, relativePath), 'utf8')
    expect(source).toContain(semanticClass)
  })
})
