/**
 * Formularfelder (Widget-Annotationen) einer exportierten Seite fest in den Seiteninhalt
 * übernehmen.
 *
 * Der Export kopiert Seiten in ein neues Dokument ohne AcroForm. Die Widgets blieben
 * sonst als eigene Ebene über dem Seiteninhalt liegen: Ein leeres Feld mit weißem
 * Hintergrund verdeckt dann eingefügten Text, und viele Viewer färben die verwaisten
 * Felder blau. Darum wird die sichtbare Darstellung (Appearance-Stream) jedes Widgets
 * als Form-XObject an seiner Position in den Inhalt gezeichnet und das Widget entfernt.
 */
import {
  concatTransformationMatrix,
  drawObject,
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  popGraphicsState,
  pushGraphicsState,
  type PDFPage,
} from 'pdf-lib'

/** Annotations-Flags (PDF 32000-1, 12.5.3). */
const FLAG_HIDDEN = 1 << 1
const FLAG_NO_VIEW = 1 << 5

type Box = [number, number, number, number]

function numbers(value: unknown, count: number): number[] | null {
  if (!(value instanceof PDFArray) || value.size() !== count) return null
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const n = value.get(i)
    if (!(n instanceof PDFNumber)) return null
    out.push(n.asNumber())
  }
  return out
}

function normalize(box: readonly number[]): Box {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = box
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]
}

/** Normale Darstellung des Widgets (bei Zustandsfeldern die zum Zustand /AS passende). */
function appearanceRef(page: PDFPage, widget: PDFDict): PDFRef | null {
  const ctx = page.doc.context
  const ap = widget.lookup(PDFName.of('AP'))
  if (!(ap instanceof PDFDict)) return null
  let normal = ap.get(PDFName.of('N'))
  const resolved = ctx.lookup(normal)
  if (resolved instanceof PDFDict && !(resolved instanceof PDFStream)) {
    const state = widget.lookup(PDFName.of('AS'))
    if (!(state instanceof PDFName)) return null
    normal = resolved.get(state)
  }
  if (normal instanceof PDFRef) {
    return ctx.lookup(normal) instanceof PDFStream ? normal : null
  }
  // Direkt eingebetteter Stream (selten): für den Verweis registrieren.
  return normal instanceof PDFStream ? ctx.register(normal) : null
}

/**
 * Bildet die Darstellung nach PDF 32000-1, 12.5.5 auf das Widget-Rechteck ab:
 * BBox (über /Matrix transformiert) → /Rect.
 */
function placement(stream: PDFStream, rect: Box): number[] | null {
  const bbox = numbers(stream.dict.lookup(PDFName.of('BBox')), 4)
  if (!bbox) return null
  const [a, b, c, d, e, f] = numbers(stream.dict.lookup(PDFName.of('Matrix')), 6) ?? [
    1, 0, 0, 1, 0, 0,
  ]
  const [x0, y0, x1, y1] = normalize(bbox)
  const corners = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([x, y]) => [a! * x! + c! * y! + e!, b! * x! + d! * y! + f!] as const)
  const xs = corners.map((p) => p[0])
  const ys = corners.map((p) => p[1])
  const bx0 = Math.min(...xs)
  const by0 = Math.min(...ys)
  const bw = Math.max(...xs) - bx0
  const bh = Math.max(...ys) - by0
  const [rx0, ry0, rx1, ry1] = rect
  if (bw <= 0 || bh <= 0 || rx1 <= rx0 || ry1 <= ry0) return null
  const sx = (rx1 - rx0) / bw
  const sy = (ry1 - ry0) / bh
  return [sx, 0, 0, sy, rx0 - sx * bx0, ry0 - sy * by0]
}

/**
 * Übernimmt alle Widgets der Seite in den Inhalt und entfernt sie aus /Annots.
 * Andere Annotationen (Links, Kommentare) bleiben unverändert.
 * @returns Anzahl entfernter Widgets
 */
export function flattenWidgets(page: PDFPage): number {
  const annots = page.node.Annots()
  if (!annots) return 0
  const ctx = page.doc.context
  const keep = PDFArray.withContext(ctx)
  let removed = 0
  for (let i = 0; i < annots.size(); i++) {
    const entry = annots.get(i)
    const dict = ctx.lookup(entry)
    if (!(dict instanceof PDFDict) || dict.get(PDFName.of('Subtype')) !== PDFName.of('Widget')) {
      keep.push(entry)
      continue
    }
    removed++
    const flags = dict.lookup(PDFName.of('F'))
    const f = flags instanceof PDFNumber ? flags.asNumber() : 0
    if (f & (FLAG_HIDDEN | FLAG_NO_VIEW)) continue
    const ref = appearanceRef(page, dict)
    const rect = numbers(dict.lookup(PDFName.of('Rect')), 4)
    if (!ref || !rect) continue
    const stream = ctx.lookup(ref) as PDFStream
    const matrix = placement(stream, normalize(rect))
    if (!matrix) continue
    // Appearance-Streams sind Form-XObjects; fehlende Kennzeichnung ergänzen.
    stream.dict.set(PDFName.of('Type'), PDFName.of('XObject'))
    stream.dict.set(PDFName.of('Subtype'), PDFName.of('Form'))
    const name = page.node.newXObject('FlatWidget', ref)
    const [ma, mb, mc, md, me, mf] = matrix as [number, number, number, number, number, number]
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(ma, mb, mc, md, me, mf),
      drawObject(name),
      popGraphicsState(),
    )
  }
  if (removed === 0) return 0
  if (keep.size() > 0) page.node.set(PDFName.of('Annots'), keep)
  else page.node.delete(PDFName.of('Annots'))
  return removed
}
