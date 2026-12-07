// Preview-only budgets: preserve the production 720p baseline and give only
// the transparent contour layer a bounded, device-aware 1080p backing store.
export function contourResolution(width, height, dpr, mode = 'clear') {
  width = Number.isFinite(Number(width)) ? Math.max(1, Number(width)) : 1
  height = Number.isFinite(Number(height)) ? Math.max(1, Number(height)) : 1
  const clear = mode === 'clear'
  const ratio = clear
    ? Math.min(Math.max(1, Number(dpr) || 1), 2, 1920 / width, 1080 / height)
    : Math.min(1, 1280 / width, 720 / height)
  return { width: Math.max(1, Math.floor(width * ratio)), height: Math.max(1, Math.floor(height * ratio)), ratio }
}

export function contourArrival(elapsed) {
  return Math.max(0, Math.min(1, (elapsed - 5080) / 2100))
}

export function contourGeometry(points, clear) {
  const corners = clear ? [[-1, -1], [1, -1], [-1, 1], [-1, 1], [1, -1], [1, 1]] : [[0, 0], [1, 0]]
  const vertices = new Float32Array(points.length * corners.length * 8)
  points.forEach(([x, y, horizontal, vertical], index) => {
    const angle = Math.atan2(horizontal, -vertical)
    corners.forEach(([cx, cy], corner) => vertices.set([
      x, y, Math.sin(index * 2.399) * 95, Math.cos(index * 2.399) * 70,
      Math.cos(angle), Math.sin(angle), cx, cy,
    ], (index * corners.length + corner) * 8))
  })
  return vertices
}
