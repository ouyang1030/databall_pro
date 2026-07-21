import { useEffect } from 'react'
import { recordCommit } from '@/lib/perf'

/**
 * Records one commit per render for the named component into the perf collector.
 *
 * Uses an effect with no dependency array so it fires on every commit — an
 * effect (not an inline call in the render body) keeps it side-effect-free from
 * React's / the React Compiler's point of view. No-op unless perf is enabled.
 */
export function useRenderCounter(component: string): void {
  useEffect(() => {
    recordCommit(component)
  })
}
