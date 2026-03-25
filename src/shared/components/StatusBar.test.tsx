import { render, screen } from '@/test/test-utils'
import { describe, it, expect } from 'vitest'
import { StatusBar } from './StatusBar'

describe('StatusBar', () => {
  it('renders frame counter', () => {
    render(<StatusBar />)
    expect(screen.getByText(/frame:/i)).toBeInTheDocument()
  })

  it('renders timestamp placeholder', () => {
    render(<StatusBar />)
    expect(screen.getByText(/00:00:00\.000/)).toBeInTheDocument()
  })

  it('renders state placeholder', () => {
    render(<StatusBar />)
    expect(screen.getByText(/state:/i)).toBeInTheDocument()
  })

  it('renders playback speed', () => {
    render(<StatusBar />)
    expect(screen.getByText(/speed:/i)).toBeInTheDocument()
  })

  it('renders annotation count', () => {
    render(<StatusBar />)
    expect(screen.getByText(/annotations: 0/i)).toBeInTheDocument()
  })

  it('renders auto-save indicator', () => {
    render(<StatusBar />)
    expect(screen.getByText(/Auto-saved/i)).toBeInTheDocument()
  })
})
