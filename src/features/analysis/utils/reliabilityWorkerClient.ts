import { AnnotationCsvError } from './kappa'
import type {
  ReliabilityWorkerRequest,
  ReliabilityWorkerResponse,
} from './reliabilityWorkerTypes'

type SuccessResponse = Exclude<ReliabilityWorkerResponse, { kind: 'error' }>

export function runReliabilityCalculation(
  request: ReliabilityWorkerRequest,
  signal: AbortSignal
): Promise<SuccessResponse> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }

  const worker = new Worker(
    new URL('./reliability.worker.ts', import.meta.url),
    {
      type: 'module',
    }
  )

  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      finish()
      reject(new DOMException('Aborted', 'AbortError'))
    }

    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }: MessageEvent<ReliabilityWorkerResponse>) => {
      finish()
      if (data.kind === 'error') {
        reject(
          data.code
            ? new AnnotationCsvError(data.code)
            : new Error(data.message)
        )
      } else {
        resolve(data)
      }
    }
    worker.onerror = event => {
      finish()
      reject(new Error(event.message))
    }
    worker.onmessageerror = () => {
      finish()
      reject(new Error('Unable to read reliability calculation result'))
    }
    try {
      worker.postMessage(request)
    } catch (error) {
      finish()
      reject(error)
    }
  })
}
