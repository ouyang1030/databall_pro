import { useTranslation } from 'react-i18next'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { playerList, type Player } from '../utils/playerComparison'

/** The tracked players of the match, in the order the lists show them. */
export function usePlayers(): Player[] {
  const { i18n } = useTranslation()
  const tracked = useTrackingStore(state => state.trackedPlayers)
  const analysis = useTrackingStore(state => state.providerAnalysis)
  return playerList(tracked, analysis, i18n.resolvedLanguage)
}
