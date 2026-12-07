const { inspectImageDimensions, assertImagePixelLimit } = require('../attachments/image-dimensions.cjs')

function dimensions(bytes, mimeType) {
  if (mimeType === 'image/png' || mimeType === 'image/jpeg') return inspectImageDimensions(bytes)
  if (mimeType === 'image/gif' && bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) {
    return assertImagePixelLimit({ width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) })
  }
  if (mimeType === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const kind = bytes.toString('ascii', 12, 16)
    if (kind === 'VP8X') return assertImagePixelLimit({ width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) })
    if (kind === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 1, 0x2a]))) return assertImagePixelLimit({ width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff })
    if (kind === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      return assertImagePixelLimit({ width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) })
    }
  }
  throw new Error('invalid-image-dimensions')
}

async function thumbnail(value, nativeImage, decodeImage) {
  const { bytes, metadata } = value
  const original = { bytes, mimeType: metadata.mimeType }
  // Old/test hosts without a decoder keep a compatible full-image response.
  if (!nativeImage) return original
  try {
    const size = dimensions(bytes, metadata.mimeType) // Bound allocation before native decoding.
    const source = nativeImage.createFromBuffer(bytes)
    if (source.isEmpty()) {
      if (!decodeImage) return original
      const preview = await decodeImage(bytes, metadata.mimeType, size)
      return preview.bytes.length < bytes.length && preview.bytes.length <= 512 * 1024 ? preview : original
    }
    const { width, height } = assertImagePixelLimit(source.getSize())
    const scale = Math.min(1, 960 / Math.max(width, height))
    const image = scale < 1 ? source.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : source
    let preview = image.toPNG(), mimeType = 'image/png'
    // Keep transparent previews intact; opaque photos/noisy screenshots use a
    // small JPEG rather than a PNG that can be larger than the source WebP.
    if (image.toJPEG && image.toBitmap) {
      const bitmap = image.toBitmap()
      let opaque = bitmap.length > 0
      for (let i = 3; opaque && i < bitmap.length; i += 4) if (bitmap[i] !== 255) opaque = false
      if (opaque) { const jpeg = image.toJPEG(82); if (jpeg.length < preview.length) { preview = jpeg; mimeType = 'image/jpeg' } }
    }
    return preview.length < bytes.length && preview.length <= 512 * 1024 ? { bytes: preview, mimeType } : original
  } catch { return original }
}
module.exports = { thumbnail, dimensions }
