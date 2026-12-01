/**
 * Unicode-Schrift für den Export (beide Builds): Textfelder mit Zeichen außerhalb von
 * WinAnsi (z. B. č, ć, đ, ł, ő) bekommen eine eingebettete DejaVu-Teilmenge statt „?“.
 * Die Schriftdaten liegen in einem eigenen Chunk und werden erst geladen, wenn ein
 * Text sie tatsächlich braucht. Fett gibt es nur für die serifenlose Schrift, kursiv nicht.
 */
import type { ExportOptions } from '@/services/pdfExport'

export const unicodeExportFont: NonNullable<ExportOptions['unicodeFont']> = async (
  doc,
  family,
  style,
) =>
  (await import('./unicode')).embedUnicodeFont(
    doc,
    family === 'sans' && style.bold ? 'sans-bold' : family,
  )
