import { useRef } from 'react'
import type { CodeButton as CodeButtonType } from '@/lib/bindings'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'

interface CodeButtonProps {
  button: CodeButtonType
  isRecording: boolean
  onToggle: (id: string) => void
}

export function CodeButton({ button, isRecording, onToggle }: CodeButtonProps) {
  const isEditMode = useCodeWindowStore(state => state.isEditMode)
  const selectedButtonId = useCodeWindowStore(state => state.selectedButtonId)
  const isSelected = selectedButtonId === button.id

  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)
  const canvasRef = useRef<HTMLElement | null>(null)

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!isEditMode) return
    e.preventDefault()
    e.stopPropagation()

    useCodeWindowStore.getState().selectButton(button.id)

    const canvas = (e.currentTarget as HTMLElement).parentElement
    if (!canvas) return
    canvasRef.current = canvas

    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: button.x,
      origY: button.y,
    }

    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !canvasRef.current) return

    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const dx = ((e.clientX - dragRef.current.startX) / rect.width) * 100
    const dy = ((e.clientY - dragRef.current.startY) / rect.height) * 100

    const newX = Math.max(0, Math.min(100 - button.width, dragRef.current.origX + dx))
    const newY = Math.max(0, Math.min(100 - button.height, dragRef.current.origY + dy))

    useCodeWindowStore.getState().updateButton(button.id, { x: newX, y: newY })
  }

  const handlePointerUp = () => {
    dragRef.current = null
    canvasRef.current = null
  }

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (isEditMode) {
      useCodeWindowStore.getState().selectButton(button.id)
    } else {
      onToggle(button.id)
    }
  }

  return (
    <button
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={`absolute flex items-center justify-center rounded-md text-xs font-semibold shadow-md select-none overflow-hidden transition-shadow ${
        isEditMode ? 'cursor-move' : 'cursor-pointer hover:brightness-110 active:scale-[0.97]'
      } ${isSelected ? 'ring-2 ring-white' : ''} ${
        isRecording ? 'animate-pulse ring-2 ring-red-500' : ''
      }`}
      style={{
        left: `${button.x}%`,
        top: `${button.y}%`,
        width: `${button.width}%`,
        height: `${button.height}%`,
        backgroundColor: button.color,
        color: getContrastColor(button.color),
        zIndex: button.zIndex,
      }}
      title={isRecording ? 'Recording...' : button.label}
    >
      <span className="truncate px-1">{button.label}</span>
      {button.shortcut && (
        <span className="absolute bottom-0.5 right-1 text-[9px] opacity-60">
          {button.shortcut.toUpperCase()}
        </span>
      )}
    </button>
  )
}

/** Returns black or white text based on background luminance */
function getContrastColor(hex: string): string {
  const c = hex.replace('#', '')
  if (c.length < 6) return '#FFFFFF'
  const r = parseInt(c.substring(0, 2), 16)
  const g = parseInt(c.substring(2, 4), 16)
  const b = parseInt(c.substring(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#FFFFFF'
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.5 ? '#000000' : '#FFFFFF'
}
