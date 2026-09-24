import { AnnotationCsvError, calculateKappa } from './kappa'
import {
  bootstrapKappaCI,
  calculateBinaryIndices,
  calculateFleissKappa,
  calculateTemporalIoU,
} from './reliability'
import type {
  ReliabilityWorkerRequest,
  ReliabilityWorkerResponse,
} from './reliabilityWorkerTypes'

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<ReliabilityWorkerRequest>) => void) | null
  postMessage: (message: ReliabilityWorkerResponse) => void
}

worker.onmessage = ({ data }) => {
  try {
    if (data.kind === 'pair') {
      const { textA, textB, targetColumn } = data
      worker.postMessage({
        kind: 'pair',
        result: calculateKappa(textA, textB, targetColumn),
        iou: calculateTemporalIoU(textA, textB, targetColumn),
        binary: calculateBinaryIndices(textA, textB, targetColumn),
        ci: bootstrapKappaCI(textA, textB, targetColumn, { iterations: 500 }),
      })
    } else {
      worker.postMessage({
        kind: 'fleiss',
        result: calculateFleissKappa(data.texts, data.targetColumn),
      })
    }
  } catch (error) {
    worker.postMessage({
      kind: 'error',
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof AnnotationCsvError ? { code: error.code } : {}),
    })
  }
}
