import { blobToBase64 } from './blobToBase64'

export interface OverlayPicture {
  id: number
  bitmap: ImageBitmap
}

export type EncodedOverlay =
  | { id: number; png: string }
  | { id: number; error: string }

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<OverlayPicture>) => void) | null
  postMessage: (message: EncodedOverlay) => void
}

/** One worker serves one export, whose pictures all have the same size. */
let canvas: OffscreenCanvas | undefined

worker.onmessage = async ({ data: { id, bitmap } }) => {
  try {
    canvas ??= new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('bitmaprenderer')
    if (!context) throw new Error('Overlay canvas is unavailable')
    context.transferFromImageBitmap(bitmap)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    worker.postMessage({ id, png: await blobToBase64(blob) })
  } catch (error) {
    worker.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
