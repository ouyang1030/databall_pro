import { describe, it, expect } from 'vitest'
import { getInterpolatedFrame } from './interpolation'
import type {
  TrackingFrame,
  PlayerPosition,
  BallPosition,
} from '@/shared/types'

// Mock types since we can't import actual bindings in this test environment easily if they are generated
// But typically we can just cast objects.

function createFrame(timestamp: number, x: number, y: number): TrackingFrame {
  return {
    frameId: Math.floor(timestamp * 25),
    timestamp,
    players: [{ teamId: 'A', playerId: '1', x, y } as PlayerPosition],
    ball: { x, y, z: 0 } as BallPosition,
  }
}

describe('Interpolation', () => {
  it('linear interpolation works as before (fallback)', () => {
    // Use frames closer together (< 0.5s gap threshold for linear interpolation)
    const frames = [createFrame(0, 0, 0), createFrame(0.1, 10, 10)]
    // Midpoint at 0.05
    const result = getInterpolatedFrame(frames, 0.05, { smoothing: false })
    expect(result).not.toBeNull()
    expect(result!.players[0]!.x).toBeCloseTo(5)
    expect(result!.ball!.x).toBeCloseTo(5)
  })

  it('smoothing reduces variance', () => {
    // Generate noisy path: True path y=0, x=t. Noise in y.
    const frames: TrackingFrame[] = []
    const n = 100
    const dt = 0.04 // 25Hz

    // Random seed for reproducibility (simple pseudo-random)
    let seed = 123
    const random = () => {
      const x = Math.sin(seed++) * 10000
      return x - Math.floor(x)
    }
    const noise = () => (random() - 0.5) * 2 // -1 to 1

    for (let i = 0; i < n; i++) {
      frames.push(createFrame(i * dt, i * dt * 10, noise()))
    }

    // Measure variance of Y in raw frames (middle section to avoid edge effects)
    let rawVar = 0
    let count = 0
    // Use indices 20 to 80
    for (let i = 20; i < 80; i++) {
      const frame = frames[i]!
      rawVar += frame.players[0]!.y * frame.players[0]!.y
      count++
    }
    rawVar /= count

    // Measure variance of Smoothed Y
    let smoothVar = 0
    count = 0
    for (let i = 20; i < 80; i++) {
      const t = i * dt
      // Using default smoothing options
      const frame = getInterpolatedFrame(frames, t, {
        smoothing: true,
        playerWindow: 0.2,
      })
      if (frame && frame.players[0]) {
        const y = frame.players[0].y
        smoothVar += y * y
        count++
      }
    }
    smoothVar /= count

    console.log(`Raw Var: ${rawVar}, Smoothed Var: ${smoothVar}`)
    expect(smoothVar).toBeLessThan(rawVar * 0.7)
  })

  it('preserves frame-level categorical attributes (possession/status)', () => {
    // These flattened keys drive marking team-detection and dead-ball fade —
    // they must survive interpolation, carried from the nearest source frame.
    const withAttrs = (
      f: TrackingFrame,
      attrs: Record<string, string>
    ): TrackingFrame => ({ ...f, ...attrs }) as TrackingFrame

    const frames = [
      withAttrs(createFrame(0.0, 0, 0), {
        team_possession: 'home',
        ball_status: 'alive',
      }),
      withAttrs(createFrame(0.1, 10, 10), {
        team_possession: 'home',
        ball_status: 'alive',
      }),
    ]

    // Smoothed path
    const smoothed = getInterpolatedFrame(frames, 0.05, {
      smoothing: true,
      playerWindow: 0.2,
    }) as unknown as Record<string, unknown>
    expect(smoothed.team_possession).toBe('home')
    expect(smoothed.ball_status).toBe('alive')

    // Linear path
    const linear = getInterpolatedFrame(frames, 0.05, {
      smoothing: false,
    }) as unknown as Record<string, unknown>
    expect(linear.team_possession).toBe('home')
    expect(linear.ball_status).toBe('alive')
  })

  it('handles gaps correctly (does not smooth across large gaps)', () => {
    // Frame at 0, 0.1, 0.2 ... GAP ... 1.0, 1.1
    // If we ask for 1.0, it should not include 0.2 in the window if it's too far?
    // Actually MaxGap = 2 * window.
    // If window is 0.2, MaxGap is 0.4.
    // Distance from 0.2 to 1.0 is 0.8. So 0.2 should have effectively 0 weight or be excluded?

    // Let's test a distinct jump.
    // 0..0.5: Position 0
    // 1.0..1.5: Position 10
    // Gap 0.5 to 1.0 is 0.5s.
    // If we behave like linear, we shouldn't interpolate the gap > 500ms (existing logic).
    // With smoothing, we also want to ensure we don't drag values across the gap if we are close to the edge.

    const frames = [
      createFrame(0.0, 0, 0),
      createFrame(0.1, 0, 0),
      createFrame(0.2, 0, 0),
      // Gap
      createFrame(1.0, 10, 0),
      createFrame(1.1, 10, 0),
      createFrame(1.2, 10, 0),
    ]

    // At 1.0, linear would just give 10.
    // Smoothing at 1.0: window [0.8, 1.2] (assuming 200ms window).
    // Frames in window: 1.0, 1.1, 1.2.
    // 0.2 is at 0.8s distance ( > window/2? no window is radius? user said windowSize=200ms. usually means diameter or radius?)
    // User said "100ms window approx 1 frame at 10hz". So windowSize is likely the radius or full width?
    // User said: "Window: [t - window, t + window]". So window is radius.
    // Wait, "if tracking is 10Hz... 100ms window approx 1 frame". This implies window is the radius.
    // If window=100ms, range is [t-100, t+100]. Total 200ms.
    // 10Hz = 100ms interval.
    // t-100 to t+100 covers t-1(edge), t, t+1(edge). So 3 frames.
    // User recommended 200ms for 10Hz (approx 2 frames radius).

    // let's assume `window` param is the half-width (radius).

    const res = getInterpolatedFrame(frames, 1.0, {
      smoothing: true,
      playerWindow: 0.2,
    })
    expect(res).not.toBeNull()
    expect(res!.players[0]!.x).toBeCloseTo(10, 0.5) // Should primarily be influenced by 1.0, 1.1, 1.2.
    // If it included 0.x, it would pull average down.
  })
})
