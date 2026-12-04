// @vitest-environment node
import * as mupdf from 'mupdf'
import { PDFDict, PDFDocument, PDFName, rgb } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { exportPdf } from '@/services/pdfExport'
import type { PageRef } from '@/types/pdf'

/** Formular mit weiß hinterlegtem, leerem Textfeld und einem Link. */
async function formPdf(): Promise<Uint8Array> {
  const d = await PDFDocument.create()
  const p = d.addPage([600, 800])
  const form = d.getForm()
  const name = form.createTextField('name')
  name.addToPage(p, { x: 100, y: 700, width: 200, height: 20, backgroundColor: rgb(1, 1, 1) })
  const filled = form.createTextField('ort')
  filled.setText('Bern')
  filled.addToPage(p, { x: 100, y: 600, width: 200, height: 20 })
  const link = d.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [10, 10, 50, 30],
    A: { S: 'URI', URI: 'https://example.com' },
  })
  p.node.addAnnot(d.context.register(link))
  return d.save()
}

function page(extra: Partial<PageRef> = {}): PageRef {
  return {
    id: 'p',
    sourceId: 's',
    sourceIndex: 0,
    box: { x: 0, y: 0, width: 600, height: 800 },
    baseRotation: 0,
    rotation: 0,
    annotations: [],
    ...extra,
  }
}

describe('Formularfelder im Export', () => {
  it('bettet Felder ein: eingefügter Text liegt sichtbar über dem leeren Feld', async () => {
    const bytes = await exportPdf(new Map([['s', await formPdf()]]), [
      page({
        annotations: [
          // Feld „name“: PDF y 700–720 → angezeigt 80–100
          {
            id: 't',
            kind: 'text',
            text: 'Ramic Dinko',
            fontSize: 12,
            color: '#000000',
            x: 104,
            y: 83,
          },
        ],
      }),
    ])
    const out = await PDFDocument.load(bytes)
    const annots = out.getPage(0).node.Annots()?.asArray() ?? []
    const subtypes = annots.map((r) =>
      String(out.context.lookup(r, PDFDict).get(PDFName.of('Subtype'))),
    )
    expect(subtypes).toEqual(['/Link']) // Widgets weg, Link bleibt

    const doc = new mupdf.PDFDocument(bytes)
    const pg = doc.loadPage(0)
    const text = pg.toStructuredText('preserve-whitespace').asText()
    expect(text).toContain('Bern') // Wert des ausgefüllten Felds bleibt sichtbar
    // Der eingefügte Text ist zu sehen (dunkle Pixel im Feld), nicht vom Feld verdeckt.
    const pix = pg.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false)
    const w = pix.getWidth()
    const px = pix.getPixels()
    let dark = 0
    for (let y = 82; y < 98; y++)
      for (let x = 104; x < 170; x++) if ((px[y * w + x] ?? 255) < 128) dark++
    expect(dark).toBeGreaterThan(20)
    doc.destroy()
  })

  it('behält die Felder auf Wunsch (Zwischenschritt beim privaten Ausfüllen)', async () => {
    const bytes = await exportPdf(new Map([['s', await formPdf()]]), [page()], {
      keepFormFields: true,
    })
    const out = await PDFDocument.load(bytes)
    expect(out.getPage(0).node.Annots()?.size()).toBe(3)
  })
})
