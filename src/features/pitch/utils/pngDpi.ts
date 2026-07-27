/**
 * PNG DPI utility for exporting high-resolution images with explicit DPI metadata.
 */

const PNG_HEADER = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

// Pre-computed CRC32 table for PNG chunk CRC calculation
const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) {
    if (c & 1) {
      c = 0xedb88320 ^ (c >>> 1)
    } else {
      c = c >>> 1
    }
  }
  CRC_TABLE[n] = c
}

export function calculateCrc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Calculates pixelRatio needed for Stage export to reach target DPI (default 300).
 * Standard CSS Web resolution is 96 DPI.
 * 300 DPI / 96 DPI = 3.125 ratio.
 */
export function getTargetPixelRatio(targetDpi = 300): number {
  const baseDpi = 96
  return Math.max(1, targetDpi / baseDpi)
}

/**
 * Replaces any existing pHYs chunks with one physical-resolution chunk.
 */
export function injectPngDpi(pngBytes: Uint8Array, dpi = 300): Uint8Array {
  if (pngBytes.length < 33) return pngBytes
  for (let i = 0; i < 8; i++) {
    if (pngBytes[i] !== PNG_HEADER[i]) return pngBytes
  }

  const isIhdr =
    pngBytes[12] === 0x49 &&
    pngBytes[13] === 0x48 &&
    pngBytes[14] === 0x44 &&
    pngBytes[15] === 0x52

  if (!isIhdr) return pngBytes

  // Convert DPI to pixels per meter (1 inch = 0.0254 meters)
  const ppm = Math.round(dpi / 0.0254)

  const physChunkLength = 9
  const physChunk = new Uint8Array(4 + 4 + physChunkLength + 4)
  const view = new DataView(physChunk.buffer)

  // Chunk length (9 bytes)
  view.setUint32(0, physChunkLength, false)

  // Chunk type 'pHYs'
  physChunk[4] = 0x70 // 'p'
  physChunk[5] = 0x48 // 'H'
  physChunk[6] = 0x59 // 'Y'
  physChunk[7] = 0x73 // 's'

  // X & Y pixels per meter
  view.setUint32(8, ppm, false)
  view.setUint32(12, ppm, false)

  // Unit: 1 = meter
  physChunk[16] = 1

  // CRC over type + data
  const crcData = physChunk.subarray(4, 17)
  const crcValue = calculateCrc32(crcData)
  view.setUint32(17, crcValue, false)

  const sourceView = new DataView(
    pngBytes.buffer,
    pngBytes.byteOffset,
    pngBytes.byteLength
  )
  const chunks: {
    start: number
    end: number
    type: string
  }[] = []
  let sourceOffset = 8
  while (sourceOffset + 12 <= pngBytes.length) {
    const length = sourceView.getUint32(sourceOffset, false)
    const end = sourceOffset + 12 + length
    if (end > pngBytes.length) return pngBytes
    const type = String.fromCharCode(
      pngBytes[sourceOffset + 4] ?? 0,
      pngBytes[sourceOffset + 5] ?? 0,
      pngBytes[sourceOffset + 6] ?? 0,
      pngBytes[sourceOffset + 7] ?? 0
    )
    chunks.push({ start: sourceOffset, end, type })
    sourceOffset = end
  }

  if (chunks[0]?.type !== 'IHDR') return pngBytes

  const removedBytes = chunks
    .filter(chunk => chunk.type === 'pHYs')
    .reduce((total, chunk) => total + chunk.end - chunk.start, 0)
  const result = new Uint8Array(
    pngBytes.length - removedBytes + physChunk.length
  )
  result.set(pngBytes.subarray(0, 8), 0)

  let resultOffset = 8
  for (const chunk of chunks) {
    if (chunk.type === 'pHYs') continue
    const sourceChunk = pngBytes.subarray(chunk.start, chunk.end)
    result.set(sourceChunk, resultOffset)
    resultOffset += sourceChunk.length
    if (chunk.type === 'IHDR') {
      result.set(physChunk, resultOffset)
      resultOffset += physChunk.length
    }
  }
  if (sourceOffset < pngBytes.length) {
    result.set(pngBytes.subarray(sourceOffset), resultOffset)
  }

  return result
}
