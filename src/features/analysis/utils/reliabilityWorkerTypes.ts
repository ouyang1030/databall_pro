import type { AnnotationRow, ReliabilityResult } from './kappa'
import type {
  BinaryIndices,
  FleissResult,
  KappaCI,
  TemporalIoUResult,
} from './reliability'

export type ReliabilityWorkerRequest =
  | {
      kind: 'pair'
      textA: string
      textB: string
      targetColumn: keyof AnnotationRow
    }
  | {
      kind: 'fleiss'
      texts: string[]
      targetColumn: keyof AnnotationRow
    }

export type ReliabilityWorkerResponse =
  | {
      kind: 'pair'
      result: ReliabilityResult
      iou: TemporalIoUResult
      binary: BinaryIndices
      ci: KappaCI
    }
  | { kind: 'fleiss'; result: FleissResult }
  | {
      kind: 'error'
      message: string
      code?: 'unclosedQuote' | 'missingColumns'
    }
