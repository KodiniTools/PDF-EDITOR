import { flushPromises, mount } from '@vue/test-utils'
import { PDFDocument } from 'pdf-lib'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ProjectsDialog from '@/private/components/ProjectsDialog.vue'
import {
  encodeProject,
  parseProjectState,
  PROJECT_MAGIC,
  ProjectFormatError,
  type ProjectHeader,
} from '@/private/projects/format'
import { useFormStore } from '@/private/stores/forms'
import { defaultProjectName, useProjectStore } from '@/private/stores/projects'
import type { RawFormField } from '@/services/pdfRenderer'
import { useDocumentStore } from '@/stores/document'

// pdf.js (Worker, Canvas) wird im Test durch eine schlanke Attrappe ersetzt.
vi.mock('@/services/pdfRenderer', () => ({
  openDocument: async (_id: string, bytes: Uint8Array) => {
    const doc = await PDFDocument.load(bytes)
    return doc.getPages().map((p) => ({
      box: { x: 0, y: 0, width: p.getWidth(), height: p.getHeight() },
      rotation: 0,
    }))
  },
  closeDocument: async () => undefined,
  renderPage: async () => undefined,
  getTextLines: async () => [],
  getFormFields: async (): Promise<RawFormField[]> => [
    {
      name: 'person.name',
      type: 'text',
      rect: [10, 10, 90, 30],
      alternativeText: 'Name',
      value: '',
      options: [],
      onValue: '',
      multiline: false,
      maxLength: 0,
      readOnly: false,
    },
  ],
}))

async function pdfFile(name: string, pageCount: number): Promise<File> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i++) doc.addPage([100 + i, 200])
  const bytes = await doc.save()
  return new File([bytes as BlobPart], name, { type: 'application/pdf' })
}

/** Zerlegt den Upload wie server/src/projects.ts. */
async function decode(blob: Blob): Promise<{ header: ProjectHeader; files: Uint8Array[] }> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  expect(new TextDecoder().decode(buf.subarray(0, 4))).toBe(PROJECT_MAGIC)
  const len = new DataView(buf.buffer, buf.byteOffset).getUint32(4, false)
  const header = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + len))) as ProjectHeader
  const files: Uint8Array[] = []
  let offset = 8 + len
  for (const s of header.sources) {
    files.push(buf.slice(offset, offset + s.size))
    offset += s.size
  }
  expect(offset).toBe(buf.length)
  return { header, files }
}

/** Projektspeicher des Servers im Speicher, als fetch-Attrappe. */
function fakeServer() {
  const store = new Map<
    string,
    { meta: Record<string, unknown>; state: unknown; files: Uint8Array[] }
  >()
  let n = 0
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const path = url.slice(url.indexOf('api/projects') + 'api/projects'.length)
    const [, id, sub, index] = path.split('/')
    const method = init?.method ?? 'GET'
    if (!id && method === 'GET') {
      return json(200, { projects: [...store.values()].map((p) => p.meta).reverse() })
    }
    if (method === 'POST' || method === 'PUT') {
      const { header, files } = await decode(init!.body as Blob)
      const pid = id ?? `00000000-0000-4000-8000-00000000000${++n}`
      if (id && !store.has(id)) return json(404, { error: 'Projekt nicht gefunden.' })
      const meta = {
        id: pid,
        name: header.name,
        createdAt: '2026-12-04T10:00:00.000Z',
        updatedAt: `2026-12-04T10:00:0${n}.000Z`,
        pageCount: header.pageCount,
        bytes: files.reduce((s, f) => s + f.length, 0),
        sources: header.sources,
      }
      store.set(pid, { meta, state: header.state, files })
      return json(id ? 200 : 201, meta)
    }
    const p = id ? store.get(id) : undefined
    if (!p) return json(404, { error: 'Projekt nicht gefunden.' })
    if (method === 'DELETE') {
      store.delete(id!)
      return json(200, { ok: true })
    }
    if (sub === 'sources') {
      return new Response(p.files[Number(index)] as BlobPart, {
        headers: { 'Content-Type': 'application/pdf' },
      })
    }
    return json(200, { ...p.meta, state: p.state })
  })
  return { store, fetchFn }
}

describe('Projektformat', () => {
  it('encodeProject: Magie, Kopflänge, Dateien in Reihenfolge', async () => {
    const header: ProjectHeader = {
      name: 'Ä-Projekt',
      pageCount: 1,
      state: {
        version: 1,
        sources: [],
        pages: [],
        selectedPageId: null,
        formValues: {},
      },
      sources: [
        { name: 'a', pageCount: 1, size: 3 },
        { name: 'b', pageCount: 1, size: 2 },
      ],
    }
    const blob = encodeProject(header, [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])])
    expect(blob.type).toBe('application/octet-stream')
    const { header: back, files } = await decode(blob)
    expect(back.name).toBe('Ä-Projekt')
    expect(files.map((f) => [...f])).toEqual([
      [1, 2, 3],
      [4, 5],
    ])
    expect(() => encodeProject(header, [])).toThrow(ProjectFormatError)
  })

  const page = {
    id: 'page_1',
    sourceId: 'src_1',
    sourceIndex: 0,
    box: { x: 0, y: 0, width: 100, height: 200 },
    baseRotation: 0,
    rotation: 90,
    annotations: [
      { id: 'a1', kind: 'text', x: 1, y: 2, text: 'Hallo', fontSize: 12, color: '#000' },
      { id: 'a2', kind: 'cover', x: 1, y: 2, width: 3, height: 4, color: '#000', redact: true },
      {
        id: 'a3',
        kind: 'image',
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        dataUrl: 'data:image/png;base64,AAAA',
      },
    ],
  }
  const state = {
    version: 1,
    sources: [{ id: 'src_1', name: 'a.pdf', pageCount: 1 }],
    pages: [page],
    selectedPageId: 'page_1',
    formValues: { 'src_1|x': 'Wert', 'src_1|y': true, 'src_1|z': 42 },
  }

  it('parseProjectState akzeptiert gültige Stände und filtert Formularwerte', () => {
    const parsed = parseProjectState(state, 1)
    expect(parsed.pages[0]?.annotations).toHaveLength(3)
    expect(parsed.formValues).toEqual({ 'src_1|x': 'Wert', 'src_1|y': true })
  })

  it('parseProjectState: Buchstabenabstand optional (alte Projekte laden weiter)', () => {
    const spaced = { ...page, annotations: [{ ...page.annotations[0], letterSpacing: 1.5 }] }
    const parsed = parseProjectState({ ...state, pages: [spaced] }, 1)
    expect(parsed.pages[0]?.annotations[0]).toMatchObject({ letterSpacing: 1.5 })
    const broken = { ...page, annotations: [{ ...page.annotations[0], letterSpacing: 'weit' }] }
    expect(() => parseProjectState({ ...state, pages: [broken] }, 1)).toThrow(/Seiten/)
  })

  it('parseProjectState lehnt beschädigte Stände ab', () => {
    const bad =
      (patch: Record<string, unknown>, count = 1) =>
      () =>
        parseProjectState({ ...state, ...patch }, count)
    expect(bad({ version: 2 })).toThrow(ProjectFormatError)
    expect(bad({}, 2)).toThrow(/Quellen/)
    expect(bad({ pages: [] })).toThrow(/Seiten/)
    expect(bad({ pages: [{ ...page, sourceId: 'fremd' }] })).toThrow(/Seiten/)
    expect(bad({ pages: [{ ...page, rotation: 45 }] })).toThrow(/Seiten/)
    expect(
      bad({ pages: [{ ...page, annotations: [{ id: 'x', kind: 'script', x: 0, y: 0 }] }] }),
    ).toThrow(/Seiten/)
    expect(
      bad({
        pages: [
          {
            ...page,
            annotations: [
              { id: 'x', kind: 'image', x: 0, y: 0, width: 1, height: 1, dataUrl: 'javascript:1' },
            ],
          },
        ],
      }),
    ).toThrow(/Seiten/)
  })

  it('defaultProjectName', () => {
    expect(defaultProjectName('Vertrag-bearbeitet.pdf')).toBe('Vertrag-bearbeitet')
    expect(defaultProjectName('.pdf')).toBe('Unbenanntes Projekt')
  })
})

describe('Projekte speichern und öffnen', () => {
  let server: ReturnType<typeof fakeServer>

  beforeEach(() => {
    setActivePinia(createPinia())
    server = fakeServer()
    vi.stubGlobal('fetch', server.fetchFn)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('Rundreise: Seiten, Elemente, Drehung, Formularwerte und IDs bleiben erhalten', async () => {
    const doc = useDocumentStore()
    const forms = useFormStore()
    const projects = useProjectStore()
    await doc.addFiles([await pdfFile('a.pdf', 2), await pdfFile('b.pdf', 1)])
    const [p1, p2, p3] = doc.pages
    doc.addAnnotation(p2!.id, {
      kind: 'text',
      text: 'Notiz',
      fontSize: 12,
      color: '#111',
      x: 5,
      y: 6,
    })
    doc.rotatePage(p1!.id, 'cw')
    doc.removePage(p3!.id) // Quelle b.pdf nur noch im Undo-Verlauf → nicht speichern
    doc.selectPage(p2!.id)
    await forms.detect(true)
    forms.values = { [`${p1!.sourceId}|person.name`]: 'Erika' }
    const before = JSON.parse(JSON.stringify(doc.pages))
    expect(doc.hasUnsavedChanges()).toBe(true)

    expect(await projects.save('Mein Projekt')).toBe(true)
    expect(projects.error).toBeNull()
    expect(projects.current?.name).toBe('Mein Projekt')
    expect(doc.hasUnsavedChanges()).toBe(false)
    const saved = [...server.store.values()][0]!
    expect(saved.files).toHaveLength(1)
    expect((saved.meta.sources as { name: string }[]).map((s) => s.name)).toEqual(['a.pdf'])

    await doc.reset()
    await flushPromises()
    expect(projects.current).toBeNull()

    const id = saved.meta.id as string
    expect(await projects.open(id)).toBe(true)
    expect(projects.error).toBeNull()
    expect(doc.pages).toEqual(before)
    expect(doc.selectedPageId).toBe(p2!.id)
    expect(doc.sources.map((s) => s.name)).toEqual(['a.pdf'])
    expect(forms.values).toEqual({ [`${p1!.sourceId}|person.name`]: 'Erika' })
    expect(projects.current).toEqual({ id, name: 'Mein Projekt' })
    expect(doc.hasUnsavedChanges()).toBe(false)
    expect(doc.canUndo).toBe(false)

    // Weiterbearbeiten und erneut speichern überschreibt dasselbe Projekt.
    doc.addAnnotation(p1!.id, { kind: 'highlight', x: 1, y: 1, width: 5, height: 5, color: '#ff0' })
    expect(await projects.save('Mein Projekt v2')).toBe(true)
    expect(server.store.size).toBe(1)
    expect(server.fetchFn).toHaveBeenLastCalledWith(
      expect.stringContaining(`api/projects/${id}`),
      expect.objectContaining({ method: 'PUT' }),
    )
    // Als neues Projekt: zweiter Eintrag.
    expect(await projects.save('Kopie', true)).toBe(true)
    expect(server.store.size).toBe(2)
    expect(projects.current?.name).toBe('Kopie')
  })

  it('Fehler beim Speichern und Öffnen werden verständlich gemeldet', async () => {
    const doc = useDocumentStore()
    const projects = useProjectStore()
    await doc.addFiles([await pdfFile('a.pdf', 1)])
    server.fetchFn.mockResolvedValueOnce(
      new Response('<html>413</html>', { status: 413, headers: { 'Content-Type': 'text/html' } }),
    )
    expect(await projects.save('x')).toBe(false)
    expect(projects.error).toBe('Das Projekt ist zu groß für den Server.')

    expect(await projects.open('00000000-0000-4000-8000-000000000999')).toBe(false)
    expect(projects.error).toBe('Projekt nicht gefunden.')
    // Das geöffnete Dokument bleibt unangetastet.
    expect(doc.pages).toHaveLength(1)
  })

  it('löscht Projekte; das geöffnete verliert seine Zuordnung', async () => {
    const doc = useDocumentStore()
    const projects = useProjectStore()
    await doc.addFiles([await pdfFile('a.pdf', 1)])
    await projects.save('Weg damit')
    const id = projects.current!.id
    expect(await projects.remove(id)).toBe(true)
    expect(projects.current).toBeNull()
    expect(projects.projects).toEqual([])
  })
})

describe('ProjectsDialog', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', fakeServer().fetchFn)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('speichert, listet und fragt vor dem Öffnen mit ungespeicherten Änderungen nach', async () => {
    const doc = useDocumentStore()
    await doc.addFiles([await pdfFile('Vertrag.pdf', 1)])
    const wrapper = mount(ProjectsDialog)
    await flushPromises()
    expect(wrapper.find('[data-testid="projects-empty"]').exists()).toBe(true)
    expect((wrapper.find('[data-testid="project-name"]').element as HTMLInputElement).value).toBe(
      'Vertrag',
    )

    await wrapper.find('[data-testid="projects-save"]').trigger('submit')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="project-item"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="project-save"]').text()).toBe('Speichern (überschreiben)')

    // Änderung, dann Öffnen → Rückfrage statt sofortigem Ersetzen.
    doc.addAnnotation(doc.pages[0]!.id, {
      kind: 'highlight',
      x: 1,
      y: 1,
      width: 5,
      height: 5,
      color: '#ff0',
    })
    await wrapper.find('[data-testid="project-open"]').trigger('click')
    expect(wrapper.find('[data-testid="project-confirm-open"]').exists()).toBe(true)
    expect(doc.pages[0]!.annotations).toHaveLength(1)

    // Löschen braucht eine Bestätigung.
    await wrapper.find('[data-testid="project-delete"]').trigger('click')
    expect(wrapper.find('[data-testid="project-confirm-delete"]').exists()).toBe(true)
    await wrapper.find('[data-testid="project-delete-confirm"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="project-item"]')).toHaveLength(0)
    wrapper.unmount()
  })
})
