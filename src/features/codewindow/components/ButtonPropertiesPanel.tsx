import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'

const COLOR_SWATCHES = [
  '#0FA06F',
  '#2196F3',
  '#FF9800',
  '#E91E63',
  '#9C27B0',
  '#90CBFB',
  '#263238',
  '#607D8B',
  '#795548',
  '#3F51B5',
  '#FFEB3B',
  '#F44336',
  '#009688',
  '#673AB7',
  '#CE93D8',
  '#1565C0',
  '#813032',
  '#E5F4D5',
  '#556600',
  '#9E9E9E',
  '#F87171',
]

export function ButtonPropertiesPanel() {
  const { t } = useTranslation()
  const selectedButtonId = useCodeWindowStore(state => state.selectedButtonId)
  const layout = useCodeWindowStore(state => state.layout)

  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const dragRef = useRef<{
    startX: number
    startY: number
    origX: number
    origY: number
  } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  if (!selectedButtonId || !layout) return null

  const button = layout.buttons.find(b => b.id === selectedButtonId)
  if (!button) return null

  const update = (updates: Record<string, unknown>) => {
    useCodeWindowStore.getState().updateButton(selectedButtonId, updates)
  }

  const handlePanelPointerDown = (e: React.PointerEvent) => {
    // Don't drag when interacting with inputs/buttons
    const tag = (e.target as HTMLElement).tagName.toLowerCase()
    if (
      tag === 'input' ||
      tag === 'button' ||
      (e.target as HTMLElement).closest('button')
    )
      return

    e.preventDefault()
    e.stopPropagation()

    // Convert to percentage-based position relative to parent
    const el = panelRef.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!el || !parent) return

    const parentRect = parent.getBoundingClientRect()
    let origX: number, origY: number
    if (pos) {
      origX = pos.x
      origY = pos.y
    } else {
      const rect = el.getBoundingClientRect()
      origX = ((rect.left - parentRect.left) / parentRect.width) * 100
      origY = ((rect.top - parentRect.top) / parentRect.height) * 100
    }

    dragRef.current = { startX: e.clientX, startY: e.clientY, origX, origY }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const handlePanelPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return
    const el = panelRef.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!parent) return
    const parentRect = parent.getBoundingClientRect()
    const dx = ((e.clientX - dragRef.current.startX) / parentRect.width) * 100
    const dy = ((e.clientY - dragRef.current.startY) / parentRect.height) * 100
    setPos({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
  }

  const handlePanelPointerUp = () => {
    dragRef.current = null
  }

  return (
    <div
      ref={panelRef}
      className="absolute w-52 bg-zinc-900 border border-zinc-700 rounded-lg p-3 shadow-xl z-50 space-y-3 cursor-grab active:cursor-grabbing"
      style={
        pos
          ? { left: `${pos.x}%`, top: `${pos.y}%` }
          : { right: '8px', top: '8px' }
      }
      onPointerDown={handlePanelPointerDown}
      onPointerMove={handlePanelPointerMove}
      onPointerUp={handlePanelPointerUp}
      onClick={e => e.stopPropagation()}
    >
      <h3 className="text-xs font-semibold text-zinc-300">
        {t('codeWindow.properties', { defaultValue: 'Button Properties' })}
      </h3>

      {/* Label */}
      <div>
        <label className="text-[10px] text-zinc-500 block mb-0.5">
          {t('codeWindow.label', { defaultValue: 'Label' })}
        </label>
        <input
          type="text"
          value={button.label}
          onChange={e => update({ label: e.target.value })}
          className="w-full h-7 px-2 text-xs bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:border-blue-500 cursor-text"
        />
      </div>

      {/* Color */}
      <div>
        <label className="text-[10px] text-zinc-500 block mb-0.5">
          {t('codeWindow.color', { defaultValue: 'Color' })}
        </label>
        <div className="flex flex-wrap gap-1">
          {COLOR_SWATCHES.map(c => (
            <button
              key={c}
              onClick={() => update({ color: c })}
              className={`w-5 h-5 rounded-sm border cursor-pointer ${
                button.color === c
                  ? 'border-white scale-110'
                  : 'border-zinc-600'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      </div>

      {/* Category */}
      <div>
        <label className="text-[10px] text-zinc-500 block mb-0.5">
          {t('codeWindow.category', { defaultValue: 'Category' })}
        </label>
        <input
          type="text"
          value={button.category}
          onChange={e => update({ category: e.target.value })}
          className="w-full h-7 px-2 text-xs bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:border-blue-500 cursor-text"
        />
      </div>

      {/* Subcategory */}
      <div>
        <label className="text-[10px] text-zinc-500 block mb-0.5">
          {t('codeWindow.subcategory', { defaultValue: 'Subcategory' })}
        </label>
        <input
          type="text"
          value={button.subcategory ?? ''}
          onChange={e => update({ subcategory: e.target.value || null })}
          className="w-full h-7 px-2 text-xs bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:border-blue-500 cursor-text"
        />
      </div>

      {/* Shortcut */}
      <div>
        <label className="text-[10px] text-zinc-500 block mb-0.5">
          {t('codeWindow.shortcut', { defaultValue: 'Shortcut' })}
        </label>
        <input
          type="text"
          value={button.shortcut ?? ''}
          maxLength={1}
          onChange={e => update({ shortcut: e.target.value || null })}
          className="w-full h-7 px-2 text-xs bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:border-blue-500 font-mono cursor-text"
          placeholder="e.g. q"
        />
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-1">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-zinc-400 hover:text-zinc-100"
          onClick={() =>
            useCodeWindowStore.getState().duplicateButton(selectedButtonId)
          }
        >
          {t('codeWindow.duplicate', { defaultValue: 'Duplicate' })}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-red-400 hover:text-red-300"
          onClick={() =>
            useCodeWindowStore.getState().deleteButton(selectedButtonId)
          }
        >
          <Trash2 className="h-3 w-3 mr-1" />
          {t('codeWindow.delete', { defaultValue: 'Delete' })}
        </Button>
      </div>
    </div>
  )
}
