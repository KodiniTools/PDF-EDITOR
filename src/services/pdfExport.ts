import {
  degrees,
  EncryptedPDFError,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setCharacterSpacing,
  StandardFonts,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib'

import { t } from '@/i18n'
import { hexToRgb } from '@/lib/color'
import {
  displayToPdf,
  normalizeRotation,
  TEXT_BASELINE_RATIO,
  TEXT_LINE_HEIGHT,
} from '@/lib/geometry'
import { customFontBytes, isCustomFont } from '@/lib/customFonts'
import { letterSpacingOf, letterSpacingWidth } from '@/lib/textLayout'
import { flattenWidgets } from '@/services/flattenWidgets'
import type {
  Annotation,
  CustomFontFamily,
  FontFamily,
  PageRef,
  Rotation,
  StandardFontFamily,
  TextAlign,
} from '@/types/pdf'

/** Schnitt einer Schrift: fett und/oder kursiv. */
export interface FontStyle {
  bold: boolean
  italic: boolean
}

/** Standardschriften je Familie: normal, fett, kursiv, fett-kursiv. */
const STANDARD_FONTS: Record<
  StandardFontFamily,
  readonly [StandardFonts, StandardFonts, StandardFonts, StandardFonts]
> = {
  sans: [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
  ],
  serif: [
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
  ],
  mono: [
    StandardFonts.Courier,
    StandardFonts.CourierBold,
    StandardFonts.CourierOblique,
    StandardFonts.CourierBoldOblique,
  ],
}

export function standardFontFor(family: StandardFontFamily, style: FontStyle): StandardFonts {
  const [regular, bold, italic, boldItalic] = STANDARD_FONTS[family]
  if (style.bold) return style.italic ? boldItalic : bold
  return style.italic ? italic : regular
}

/** Anteil des freien Platzes links von einer Zeile je Ausrichtung. */
const ALIGN_FACTOR: Record<TextAlign, number> = { left: 0, center: 0.5, right: 1 }

/** Fehler mit nutzerfreundlicher Meldung; die technische Ursache steht in `cause`. */
export class PdfEditorError extends Error {
  readonly cause: unknown

  constructor(message: string, options?: { cause?: unknown }) {
    super(message)
    this.name = 'PdfEditorError'
    this.cause = options?.cause
  }
}

export const HIGHLIGHT_OPACITY = 0.35

/**
 * Prüft, ob pdf-lib die Datei verarbeiten kann (z. B. keine Verschlüsselung).
 * Wirft eine PdfEditorError mit nutzerfreundlicher Meldung.
 */
export async function validatePdf(bytes: Uint8Array): Promise<void> {
  try {
    await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (err) {
    if (err instanceof EncryptedPDFError) {
      throw new PdfEditorError(t('error.pdfEncrypted'), { cause: err })
    }
    throw new PdfEditorError(t('error.pdfInvalid'), { cause: err })
  }
}

/** Ersetzt Zeichen, die die Standardschrift (WinAnsi) nicht kodieren kann, durch „?“. */
export function sanitizeForFont(text: string, font: PDFFont): string {
  let out = ''
  for (const ch of text) {
    try {
      font.encodeText(ch)
      out += ch
    } catch {
      out += '?'
    }
  }
  return out
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; type: 'png' | 'jpg' } {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl)
  if (!m?.[1] || !m[2]) {
    throw new PdfEditorError(t('error.imageFormatExport'))
  }
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return { bytes, type: m[1].toLowerCase() === 'png' ? 'png' : 'jpg' }
}

interface DrawContext {
  doc: PDFDocument
  /** Lädt eine Standard- oder eigene Schrift bei Bedarf und bettet sie nur einmal ein. */
  font: (family: FontFamily, style: FontStyle) => Promise<PDFFont>
  /** Optional: Schrift für Text außerhalb von WinAnsi (z. B. č, ć, đ). */
  unicodeFont?: (family: StandardFontFamily, style: FontStyle) => Promise<PDFFont>
  images: Map<string, PDFImage>
}

/** Prüft, ob die Schrift alle Zeichen kodieren kann (Standardschriften werfen sonst). */
function canEncode(text: string, font: PDFFont): boolean {
  try {
    font.encodeText(text)
    return true
  } catch {
    return false
  }
}

async function drawAnnotation(
  page: PDFPage,
  a: Annotation,
  rotation: Rotation,
  ctx: DrawContext,
): Promise<void> {
  const box = page.getCropBox()
  const rotate = degrees(rotation)

  switch (a.kind) {
    case 'highlight': {
      // Anker = linke untere Ecke im angezeigten Raum; pdf-lib dreht um diesen Punkt.
      const anchor = displayToPdf({ x: a.x, y: a.y + a.height }, box, rotation)
      const c = hexToRgb(a.color)
      page.drawRectangle({
        x: anchor.x,
        y: anchor.y,
        width: a.width,
        height: a.height,
        rotate,
        color: rgb(c.r, c.g, c.b),
        opacity: HIGHLIGHT_OPACITY,
      })
      return
    }
    case 'cover': {
      const anchor = displayToPdf({ x: a.x, y: a.y + a.height }, box, rotation)
      const c = hexToRgb(a.color)
      page.drawRectangle({
        x: anchor.x,
        y: anchor.y,
        width: a.width,
        height: a.height,
        rotate,
        color: rgb(c.r, c.g, c.b),
        opacity: 1,
      })
      return
    }
    case 'text': {
      const c = hexToRgb(a.color)
      const lines = a.text.split(/\r?\n/)
      const lineHeight = a.fontSize * TEXT_LINE_HEIGHT
      const family = a.font ?? 'sans'
      const style: FontStyle = { bold: a.bold === true, italic: a.italic === true }
      let font = await ctx.font(family, style)
      // Eigene Schriften sind eingebettet und bringen ihre Zeichen selbst mit.
      if (
        !isCustomFont(family) &&
        ctx.unicodeFont &&
        !canEncode(a.text.replace(/\r?\n/g, ''), font)
      ) {
        font = await ctx.unicodeFont(family, style)
      }
      const drawn = lines.map((line) => sanitizeForFont(line, font))
      // Ausrichtung innerhalb des Blocks (so breit wie die längste Zeile), wie im Editor.
      const factor = ALIGN_FACTOR[a.align ?? 'left']
      // Breiten inklusive Buchstabenabstand (je Zeichen, wie CSS `letter-spacing` im Editor).
      const widths = drawn.map((line) =>
        factor ? font.widthOfTextAtSize(line, a.fontSize) + letterSpacingWidth(line, a) : 0,
      )
      const blockWidth = Math.max(0, ...widths)
      const spacing = letterSpacingOf(a)
      drawn.forEach((line, i) => {
        if (!line) return
        const baseline = a.y + i * lineHeight + a.fontSize * TEXT_BASELINE_RATIO
        const offset = (blockWidth - (widths[i] ?? 0)) * factor
        const anchor = displayToPdf({ x: a.x + offset, y: baseline }, box, rotation)
        // `Tc` (Zeichenabstand) in eigenem Grafikzustand, damit er nichts anderes beeinflusst.
        // Die Textmatrix hat Maßstab 1, der Wert gilt also direkt in Seitenpunkten.
        if (spacing !== 0) page.pushOperators(pushGraphicsState(), setCharacterSpacing(spacing))
        page.drawText(line, {
          x: anchor.x,
          y: anchor.y,
          size: a.fontSize,
          font,
          color: rgb(c.r, c.g, c.b),
          rotate,
        })
        if (spacing !== 0) page.pushOperators(popGraphicsState())
      })
      return
    }
    case 'image': {
      let image = ctx.images.get(a.dataUrl)
      if (!image) {
        const { bytes, type } = dataUrlToBytes(a.dataUrl)
        image = type === 'png' ? await ctx.doc.embedPng(bytes) : await ctx.doc.embedJpg(bytes)
        ctx.images.set(a.dataUrl, image)
      }
      const anchor = displayToPdf({ x: a.x, y: a.y + a.height }, box, rotation)
      page.drawImage(image, {
        x: anchor.x,
        y: anchor.y,
        width: a.width,
        height: a.height,
        rotate,
      })
      return
    }
    default: {
      const exhaustive: never = a
      throw new PdfEditorError(`Unbekannte Annotation: ${JSON.stringify(exhaustive)}`)
    }
  }
}

/**
 * Baut aus den Seitenverweisen ein neues PDF: Reihenfolge, Drehung und
 * Annotationen werden übernommen. Quellen werden nicht verändert.
 */
export interface ExportOptions {
  /**
   * Bettet eine Unicode-Schrift ein, wenn ein Textfeld Zeichen außerhalb von
   * WinAnsi enthält (siehe lib/fonts/exportFont.ts). Ohne: Ersatz durch „?“.
   */
  unicodeFont?: (doc: PDFDocument, family: StandardFontFamily, style: FontStyle) => Promise<PDFFont>
  /**
   * Liefert die Datei einer eigenen Schrift (Standard: aus `src/assets/fonts/editor/`).
   * `null`: Schrift unbekannt, der Text wird in Helvetica gesetzt.
   */
  customFont?: (family: CustomFontFamily, style: FontStyle) => Promise<Uint8Array> | null
  /**
   * Formularfelder als Widgets erhalten statt sie fest in den Inhalt zu übernehmen
   * (nur für den Zwischenschritt des privaten Exports, der sie danach selbst ausfüllt).
   */
  keepFormFields?: boolean
}

export async function exportPdf(
  sources: ReadonlyMap<string, Uint8Array>,
  pages: readonly PageRef[],
  options: ExportOptions = {},
): Promise<Uint8Array> {
  if (pages.length === 0) {
    throw new PdfEditorError(t('error.nothingToExport'))
  }

  const out = await PDFDocument.create()
  const fontKey = (family: FontFamily, style: FontStyle) =>
    `${family}:${style.bold ? 'b' : ''}${style.italic ? 'i' : ''}`
  const fonts = new Map<string, Promise<PDFFont>>()
  const loadCustom = options.customFont ?? customFontBytes
  /** Eigene Schrift vollständig einbetten (Teilmengen sind bei manchen Schriften fehlerhaft). */
  async function embedCustom(family: CustomFontFamily, style: FontStyle): Promise<PDFFont> {
    const pending = loadCustom(family, style)
    if (!pending) return out.embedFont(standardFontFor('sans', style))
    let bytes: Uint8Array
    try {
      bytes = await pending
    } catch (err) {
      throw new PdfEditorError(t('error.fontLoadFailed'), { cause: err })
    }
    out.registerFontkit((await import('@pdf-lib/fontkit')).default)
    try {
      return await out.embedFont(bytes, { subset: false })
    } catch (err) {
      throw new PdfEditorError(t('error.fontEmbedFailed'), { cause: err })
    }
  }
  const ctx: DrawContext = {
    doc: out,
    font: (family, style) => {
      const key = fontKey(family, style)
      let font = fonts.get(key)
      if (!font) {
        font = isCustomFont(family)
          ? embedCustom(family, style)
          : out.embedFont(standardFontFor(family, style))
        fonts.set(key, font)
      }
      return font
    },
    images: new Map(),
  }
  const { unicodeFont } = options
  if (unicodeFont) {
    const unicodeFonts = new Map<string, Promise<PDFFont>>()
    ctx.unicodeFont = (family, style) => {
      const key = fontKey(family, style)
      let font = unicodeFonts.get(key)
      if (!font) {
        font = unicodeFont(out, family, style)
        unicodeFonts.set(key, font)
      }
      return font
    }
  }

  // Pro Quelle einmal laden und alle benötigten Seiten in einem Aufruf kopieren,
  // damit gemeinsame Ressourcen (Fonts, Bilder) nicht mehrfach eingebettet werden.
  const copied = new Map<PageRef, PDFPage>()
  const bySource = new Map<string, PageRef[]>()
  for (const p of pages) {
    const list = bySource.get(p.sourceId) ?? []
    list.push(p)
    bySource.set(p.sourceId, list)
  }
  for (const [sourceId, refs] of bySource) {
    const bytes = sources.get(sourceId)
    if (!bytes) throw new PdfEditorError(t('error.sourceMissing', { id: sourceId }))
    let src: PDFDocument
    try {
      src = await PDFDocument.load(bytes, { updateMetadata: false })
    } catch (err) {
      throw new PdfEditorError(t('error.sourceUnreadable'), { cause: err })
    }
    const result = await out.copyPages(
      src,
      refs.map((r) => r.sourceIndex),
    )
    refs.forEach((r, i) => {
      const page = result[i]
      if (page) copied.set(r, page)
    })
  }

  for (const ref of pages) {
    const page = copied.get(ref)
    if (!page) throw new PdfEditorError(t('error.pageCopyFailed'))
    out.addPage(page)
    const total = normalizeRotation(ref.baseRotation + ref.rotation)
    page.setRotation(degrees(total))
    // Formularfelder fest einbetten, damit sie nicht über eingefügtem Text liegen.
    if (!options.keepFormFields) flattenWidgets(page)
    for (const a of ref.annotations) {
      await drawAnnotation(page, a, total, ctx)
    }
  }

  out.setProducer('PDF-Editor (Vue 3, pdf-lib)')
  return out.save()
}
