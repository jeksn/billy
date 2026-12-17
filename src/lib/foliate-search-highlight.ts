/**
 * Selection-style in-book highlight for foliate search matches.
 *
 * foliate's own search annotations draw hardcoded red outline boxes via
 * Overlayer.outline, and the overlayer SVG lives in a closed shadow root so
 * app CSS cannot restyle them. Instead the reader overrides
 * view.addAnnotation and passes this draw function to the overlayer's public
 * add(): filled, semi-transparent rects over the matched text, like a text
 * selection. Kept here so future in-book annotations (bookmarks, notes) can
 * reuse the same style.
 */

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Prefix foliate uses for search-match annotation values. */
export const SEARCH_ANNOTATION_PREFIX = 'foliate-search:'

export interface HighlightRect {
  left: number
  top: number
  height: number
  width: number
}

export function drawMatchHighlight(rects: HighlightRect[]): SVGElement {
  const g = document.createElementNS(SVG_NS, 'g')
  // Amber at low opacity reads as a selection on the light, paper, and dark
  // reading themes alike.
  g.setAttribute('fill', '#f59e0b')
  g.setAttribute('fill-opacity', '0.35')
  for (const { left, top, height, width } of rects) {
    const rect = document.createElementNS(SVG_NS, 'rect')
    rect.setAttribute('x', String(left))
    rect.setAttribute('y', String(top))
    rect.setAttribute('width', String(width))
    rect.setAttribute('height', String(height))
    g.append(rect)
  }
  return g
}
