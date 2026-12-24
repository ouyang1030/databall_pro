/** A piece of the video frame, in fractions of its size. */
export interface VideoCrop {
  x: number
  y: number
  width: number
  height: number
}

/** Crops of any size side by side on one sheet, each filling a cell. */
export interface CropSheet {
  cellWidth: number
  cellHeight: number
  columns: number
  width: number
  height: number
}

/** Pixels on a sheet at most: what a frame of the preview has time for. */
const SHEET_PIXELS = 80_000
const SHEET_WIDTH = 1024
const CELL_ASPECT = 2 / 3
/** Cells a little finer than the video, so scaling back does not show steps. */
const OVERSAMPLING = 1.25

/** Lay out a sheet whose cells are as fine as the largest crop needs, or as
 *  the number of crops allows. */
export function cropSheet(
  crops: readonly VideoCrop[],
  frame: { width: number; height: number }
): CropSheet {
  const largest = Math.max(...crops.map(crop => crop.height)) * frame.height
  const affordable = Math.sqrt(SHEET_PIXELS / crops.length / CELL_ASPECT)
  const cellHeight = Math.round(
    Math.max(24, Math.min(largest * OVERSAMPLING, affordable))
  )
  const cellWidth = Math.round(cellHeight * CELL_ASPECT)
  const columns = Math.min(crops.length, Math.floor(SHEET_WIDTH / cellWidth))
  return {
    cellWidth,
    cellHeight,
    columns,
    width: columns * cellWidth,
    height: Math.ceil(crops.length / columns) * cellHeight,
  }
}

/** Top-left corner of a crop's cell on the sheet, in pixels. */
export function cellOrigin(sheet: CropSheet, index: number): [number, number] {
  return [
    (index % sheet.columns) * sheet.cellWidth,
    Math.floor(index / sheet.columns) * sheet.cellHeight,
  ]
}

/** One crop's own pixels, copied out of the sheet's. */
export function cellPixels(
  pixels: Uint8Array,
  sheet: CropSheet,
  index: number
): Uint8Array {
  const [left, top] = cellOrigin(sheet, index)
  const row = sheet.cellWidth * 4
  const cell = new Uint8Array(row * sheet.cellHeight)
  for (let y = 0; y < sheet.cellHeight; y++) {
    const from = ((top + y) * sheet.width + left) * 4
    cell.set(pixels.subarray(from, from + row), y * row)
  }
  return cell
}

const VERTEX_SHADER = `
attribute vec4 corner;
varying vec2 position;
void main() {
  position = corner.zw;
  gl_Position = vec4(corner.xy, 0.0, 1.0);
}`
const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 position;
uniform sampler2D frame;
void main() {
  gl_FragColor = texture2D(frame, position);
}`

let context: WebGLRenderingContext | null = null

function createContext(): WebGLRenderingContext | null {
  const gl = document
    .createElement('canvas')
    .getContext('webgl', { antialias: false, depth: false })
  const program = gl?.createProgram()
  if (!gl || !program) return null
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.bindAttribLocation(program, 0, 'corner')
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  return gl
}

/** Full-frame exports share the preview's context. Drop the large backing
 * buffers after the last frame, keeping the shaders and bindings for reuse. */
export function releaseVideoCropBuffers(): void {
  const gl = context
  if (!gl || gl.isContextLost()) return
  gl.canvas.width = gl.canvas.height = 1
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  )
}

/**
 * RGBA pixels of a sheet of crops, first row on top. Null when the picture
 * cannot be read: no WebGL, a lost context, a video the page may not look into.
 *
 * Copying a video frame to a 2D canvas and reading it back took 14 ms at
 * 1080p in the macOS webview, whatever part of it was wanted. Letting the GPU
 * cut out the crops leaves a small sheet to read, in 3 ms.
 */
export function readVideoCrops(
  image: TexImageSource,
  crops: readonly VideoCrop[],
  sheet: CropSheet,
  destination?: Uint8Array
): Uint8Array | null {
  if (!context || context.isContextLost()) context = createContext()
  const gl = context
  if (!gl) return null
  if (gl.canvas.width < sheet.width) gl.canvas.width = sheet.width
  if (gl.canvas.height < sheet.height) gl.canvas.height = sheet.height
  const { width, height } = gl.canvas

  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
  } catch {
    return null
  }
  const corners = crops.flatMap((crop, index) => {
    const [x, y] = cellOrigin(sheet, index)
    // GL counts rows from the bottom and is read back in that order, so the
    // sheet is drawn upside down to come out with its first row on top.
    const left = (x / width) * 2 - 1
    const right = ((x + sheet.cellWidth) / width) * 2 - 1
    const top = (y / height) * 2 - 1
    const bottom = ((y + sheet.cellHeight) / height) * 2 - 1
    const topLeft = [left, top, crop.x, crop.y]
    const topRight = [right, top, crop.x + crop.width, crop.y]
    const bottomLeft = [left, bottom, crop.x, crop.y + crop.height]
    const bottomRight = [
      right,
      bottom,
      crop.x + crop.width,
      crop.y + crop.height,
    ]
    return [
      ...topLeft,
      ...topRight,
      ...bottomLeft,
      ...topRight,
      ...bottomRight,
      ...bottomLeft,
    ]
  })
  gl.viewport(0, 0, width, height)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STREAM_DRAW)
  gl.drawArrays(gl.TRIANGLES, 0, crops.length * 6)
  const pixels = destination ?? new Uint8Array(sheet.width * sheet.height * 4)
  gl.readPixels(
    0,
    0,
    sheet.width,
    sheet.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels
  )
  return gl.getError() === gl.NO_ERROR ? pixels : null
}
