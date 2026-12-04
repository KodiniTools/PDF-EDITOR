/**
 * Export mit echtem Schwärzen (nur privater Build).
 *
 * Ablauf in zwei Durchgängen, damit Annotationen des Nutzers (z. B. ein Text
 * „[geschwärzt]“ auf der Fläche) nicht mit entfernt werden:
 *  1. pdf-lib: Seiten in Reihenfolge/Drehung ohne Annotationen exportieren,
 *     MuPDF: Inhalt unter allen Schwärzungsflächen entfernen, Metadaten löschen.
 *     Danach ggf. Formularfelder ausfüllen und einbetten (MuPDF, forms/fill.ts) –
 *     nach dem Schwärzen, damit Felder in geschwärzten Bereichen schon entfernt sind.
 *  2. pdf-lib: das bereinigte PDF als einzige Quelle nehmen und alle Annotationen
 *     einzeichnen – die Schwärzungsflächen selbst als deckende Rechtecke in ihrer Farbe
 *     (Standard schwarz; weiß bei ersetzten Textzeilen aus „Text bearbeiten“).
 */
import { unicodeExportFont } from '@/lib/fonts/exportFont'
import { normalizeRotation, TEXT_LINE_HEIGHT } from '@/lib/geometry'
import { exportPdf, type ExportOptions } from '@/services/pdfExport'
import type { Annotation, CoverAnnotation, PageRef, TextAnnotation } from '@/types/pdf'

import { fillFormFields, type FieldFallback, type FieldValues } from '../forms/fill'
import { applyTrueRedactions, type RedactionRect, type RedactionReport } from './trueRedaction'

/** Quell-ID des Zwischenergebnisses im zweiten Durchgang. */
const REDACTED_SOURCE = '__redacted__'

export function isRedaction(a: Annotation): a is CoverAnnotation & { redact: true } {
  return a.kind === 'cover' && a.redact === true
}

export function hasRedactions(pages: readonly PageRef[]): boolean {
  return pages.some((p) => p.annotations.some(isRedaction))
}

export interface PrivateExportOptions {
  /** Formularwerte je Seite (Index = Position in `pages`); leer = nichts ausfüllen. */
  formValues?: ReadonlyArray<FieldValues | undefined>
  /**
   * Ersatzdarstellung je Seite (Index wie `formValues`): Felder, die MuPDF nicht
   * ausfüllen konnte, werden als Text an ihrer Position eingezeichnet.
   */
  formFallback?: ReadonlyArray<readonly FieldFallback[] | undefined>
}

type Box = { x: number; y: number; width: number; height: number }

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** Wert eines nicht gefundenen Felds als Text im Feldrechteck (wie die Vorschau im Editor). */
export function fallbackText(f: FieldFallback, index: number): TextAnnotation {
  const { rect } = f
  const fontSize = Math.max(6, Math.min(12, rect.height * 0.7))
  const lineHeight = fontSize * TEXT_LINE_HEIGHT
  return {
    id: `form-fallback-${index}`,
    kind: 'text',
    text: f.text,
    fontSize,
    color: '#000000',
    x: rect.x + 2,
    // Einzeilig senkrecht zentriert, mehrzeilig oben im Feld.
    y: f.multiline ? rect.y + 1 : rect.y + Math.max(0, (rect.height - lineHeight) / 2),
  }
}

/**
 * Textfelder mit č, ć, đ usw. erhalten eine eingebettete Unicode-Schrift.
 * Fett gibt es dort nur für die serifenlose Schrift, kursiv nicht.
 */
const EXPORT_OPTIONS: ExportOptions = { unicodeFont: unicodeExportFont }

export async function exportWithRedactions(
  sources: ReadonlyMap<string, Uint8Array>,
  pages: readonly PageRef[],
  options: PrivateExportOptions = {},
): Promise<{ bytes: Uint8Array; report: RedactionReport | null }> {
  const formValues = options.formValues ?? []
  const fillForms = formValues.some((v) => v !== undefined && v.size > 0)
  if (!hasRedactions(pages) && !fillForms) {
    return { bytes: await exportPdf(sources, pages, EXPORT_OPTIONS), report: null }
  }

  // 1. Nur Seiten (Reihenfolge, Drehung), dann schwärzen und Formulare ausfüllen.
  let intermediate = await exportPdf(
    sources,
    pages.map((p) => ({ ...p, annotations: [] })),
  )
  let report: RedactionReport | null = null
  if (hasRedactions(pages)) {
    const rects: RedactionRect[][] = pages.map((p) =>
      p.annotations.filter(isRedaction).map(({ x, y, width, height }) => ({ x, y, width, height })),
    )
    const result = await applyTrueRedactions(intermediate, rects, { blackBoxes: false })
    intermediate = result.bytes
    report = result.report
  }
  let missing: TextAnnotation[][] = []
  if (fillForms) {
    const filled = await fillFormFields(intermediate, formValues)
    intermediate = filled.bytes
    const fallback = options.formFallback ?? []
    let n = 0
    missing = pages.map((p, i) => {
      const redactions = p.annotations.filter(isRedaction)
      return (
        (fallback[i] ?? [])
          // Felder in geschwärzten Bereichen hat MuPDF entfernt – sie dürfen nicht
          // als Text zurückkommen (der Inhalt läge sonst unter der Fläche im PDF).
          .filter(
            (f) =>
              f.text !== '' &&
              !filled.filledNames[i]?.has(f.name) &&
              !redactions.some((r) => overlaps(r, f.rect)),
          )
          .map((f) => fallbackText(f, n++))
      )
    })
    if (n > 0) {
      console.warn(`[pdf-editor] ${n} Formularwert(e) nicht im Feld gefunden, als Text eingefügt`)
    }
  }
  const redacted = intermediate

  // 2. Annotationen auf das bereinigte PDF zeichnen. Die Drehung steckt bereits im
  //    Zwischenergebnis, daher baseRotation = Gesamtdrehung, rotation = 0.
  const second: PageRef[] = pages.map((p, index) => ({
    ...p,
    sourceId: REDACTED_SOURCE,
    sourceIndex: index,
    baseRotation: normalizeRotation(p.baseRotation + p.rotation),
    rotation: 0,
    // Ersatztexte zuerst: wie eingebettete Felder liegen sie unter den Annotationen.
    annotations: [
      ...(missing[index] ?? []),
      ...p.annotations.map((a) => (isRedaction(a) ? { ...a, color: a.color || '#000000' } : a)),
    ],
  }))
  const bytes = await exportPdf(new Map([[REDACTED_SOURCE, redacted]]), second, EXPORT_OPTIONS)
  return { bytes, report }
}
