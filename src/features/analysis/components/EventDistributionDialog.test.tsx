import { render, screen, within } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { findEventInFrame } from '../utils/eventAttribution'
import type { TrackingFrame, PlayerPosition } from '@/shared/types'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { EventDistributionDialog } from './EventDistributionDialog'

describe('findEventInFrame event attribution logic', () => {
  const mockPlayers: PlayerPosition[] = [
    { playerId: 'Home_9', teamId: 'Home', x: 10, y: 5 },
    { playerId: 'Away_11', teamId: 'Away', x: -10, y: -5 },
    { playerId: 'Home_26', teamId: 'Home', x: -45, y: 0 },
    { playerId: 'Away_32', teamId: 'Away', x: 45, y: 0 },
  ]

  it('identifies events directly when actor keys are matched', () => {
    const frame = {
      frameId: 1,
      timestamp: 1.0,
      players: mockPlayers,
      ball: { x: 10, y: 5, z: 0 },
      event: 'pass',
      actor: 'Home_9',
    } as unknown as TrackingFrame

    const result = findEventInFrame(frame, 'event', ['actor'], [])
    expect(result).not.toBeNull()
    expect(result?.type).toBe('pass')
    expect(result?.teamId).toBe('Home')
    expect(result?.playerId).toBe('Home_9')
    expect(result?.x).toBe(10)
    expect(result?.y).toBe(5)
  })

  it('returns null if the event key is empty or not matched', () => {
    const frame = {
      frameId: 1,
      timestamp: 1.0,
      players: mockPlayers,
      ball: { x: 10, y: 5, z: 0 },
      event: 'none',
    } as unknown as TrackingFrame

    const result = findEventInFrame(frame, 'event', [], [])
    expect(result).toBeNull()
  })

  describe('fallback to ball position', () => {
    it('determines shot team from pitch side (right side = Home, left side = Away)', () => {
      // 1. Ball at positive X (right side) during a shot -> should attribute to Home, even if Away player is closer
      const frameRight = {
        frameId: 2,
        timestamp: 2.0,
        players: [
          { playerId: 'Away_32', teamId: 'Away', x: 44.5, y: 0.5 }, // Extremely close to ball
          { playerId: 'Home_9', teamId: 'Home', x: 42.0, y: 0.0 }, // Further away
        ],
        ball: { x: 45.0, y: 0.0, z: 0.2 },
        event: 'shot',
      } as unknown as TrackingFrame

      const resultRight = findEventInFrame(frameRight, 'event', [], [])
      expect(resultRight).not.toBeNull()
      expect(resultRight?.type).toBe('shot')
      expect(resultRight?.teamId).toBe('Home') // Attributed to Home due to positive X
      expect(resultRight?.playerId).toBe('Home_9')

      // 2. Ball at negative X (left side) during a shot -> should attribute to Away, even if Home player is closer
      const frameLeft = {
        frameId: 3,
        timestamp: 3.0,
        players: [
          { playerId: 'Home_26', teamId: 'Home', x: -44.5, y: 0.5 }, // Extremely close to ball
          { playerId: 'Away_11', teamId: 'Away', x: -42.0, y: 0.0 }, // Further away
        ],
        ball: { x: -45.0, y: 0.0, z: 0.2 },
        event: 'shot',
      } as unknown as TrackingFrame

      const resultLeft = findEventInFrame(frameLeft, 'event', [], [])
      expect(resultLeft).not.toBeNull()
      expect(resultLeft?.type).toBe('shot')
      expect(resultLeft?.teamId).toBe('Away') // Attributed to Away due to negative X
      expect(resultLeft?.playerId).toBe('Away_11')
    })

    it('determines pass team from possession team (restricting closest player search)', () => {
      // Ball is close to Away_11 (distance ~2) but possession is home.
      // So Home_9 (distance ~5) should be chosen since possession matches.
      const framePossessionHome = {
        frameId: 4,
        timestamp: 4.0,
        players: [
          { playerId: 'Away_11', teamId: 'Away', x: 2, y: 0 }, // dist = 2
          { playerId: 'Home_9', teamId: 'Home', x: 5, y: 0 }, // dist = 5
        ],
        ball: { x: 0, y: 0, z: 0 },
        event: 'pass',
        team_possession: 'home',
      } as unknown as TrackingFrame

      const result = findEventInFrame(framePossessionHome, 'event', [], [])
      expect(result).not.toBeNull()
      expect(result?.type).toBe('pass')
      expect(result?.teamId).toBe('Home')
      expect(result?.playerId).toBe('Home_9')
    })

    it('falls back to closest player overall when target team has no players in the frame', () => {
      // Possession is 'home', but there are only Away players.
      // It should fall back to closest player overall.
      const frameNoHomePlayers = {
        frameId: 5,
        timestamp: 5.0,
        players: [{ playerId: 'Away_11', teamId: 'Away', x: 2, y: 0 }],
        ball: { x: 0, y: 0, z: 0 },
        event: 'pass',
        team_possession: 'home',
      } as unknown as TrackingFrame

      const result = findEventInFrame(frameNoHomePlayers, 'event', [], [])
      expect(result).not.toBeNull()
      expect(result?.teamId).toBe('Away')
      expect(result?.playerId).toBe('Away_11')
    })

    it('falls back to closest player overall when possession info is missing or invalid', () => {
      const frameNoPossession = {
        frameId: 6,
        timestamp: 6.0,
        players: [
          { playerId: 'Away_11', teamId: 'Away', x: 2, y: 0 },
          { playerId: 'Home_9', teamId: 'Home', x: 5, y: 0 },
        ],
        ball: { x: 0, y: 0, z: 0 },
        event: 'pass',
      } as unknown as TrackingFrame

      const result = findEventInFrame(frameNoPossession, 'event', [], [])
      expect(result).not.toBeNull()
      expect(result?.teamId).toBe('Away') // Away_11 is closer (dist 2 vs 5)
      expect(result?.playerId).toBe('Away_11')
    })
  })
})

describe('EventDistributionDialog native provider events', () => {
  it('renders canonical provider events from the active dataset', () => {
    useTrackingStore.setState({
      frames: [
        {
          frameId: 10,
          timestamp: 1,
          players: [{ teamId: 'Home', playerId: 'opaque-player', x: 1, y: 2 }],
          ball: { x: 1, y: 2, z: 0 },
        },
      ],
      hasData: true,
      isLoading: false,
      providerAnalysis: {
        teams: [{ teamId: 'opaque-home', side: 'Home', name: 'Ajax' }],
        players: [
          {
            playerId: 'opaque-player',
            teamId: 'opaque-home',
            side: 'Home',
            name: 'Actual Player',
            jersey: 9,
          },
        ],
        events: [
          {
            eventId: 'event-1',
            eventType: 'pass',
            frameId: 10,
            timestamp: 1,
            x: 1,
            y: 2,
            teamId: 'opaque-home',
            teamSide: 'Home',
            playerId: 'opaque-player',
          },
        ],
      },
    })

    render(<EventDistributionDialog open onOpenChange={() => undefined} />)

    const passCard =
      screen.getAllByText('Pass')[0]?.parentElement?.parentElement
    expect(passCard).not.toBeNull()
    expect(within(passCard as HTMLElement).getByText('1')).toBeInTheDocument()
  })
})
