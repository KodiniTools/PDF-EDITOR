import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'

import { createHandler } from '../app.ts'
import { loadConfig } from '../config.ts'
import {
  cleanName,
  createProjectStore,
  decodeProjectUpload,
  isProjectId,
  PROJECT_MAGIC,
  ProjectError,
} from '../projects.ts'

const PDF_A = Buffer.from('%PDF-1.7\nA-Inhalt\n%%EOF\n')
const PDF_B = Buffer.from('%PDF-1.4\nB\n%%EOF\n')

/** Baut das Übertragungsformat wie das Frontend (src/private/projects/format.ts). */
function encode(header: Record<string, unknown>, files: Buffer[]): Buffer {
  const head = Buffer.from(JSON.stringify(header), 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(head.length)
  return Buffer.concat([Buffer.from(PROJECT_MAGIC, 'latin1'), len, head, ...files])
}

function upload(name = 'Vertrag', files = [PDF_A, PDF_B]): Buffer {
  return encode(
    {
      name,
      pageCount: 3,
      state: { version: 1, pages: [{ id: 'page_1' }] },
      sources: files.map((f, i) => ({ name: `datei-${i}.pdf`, pageCount: i + 1, size: f.length })),
    },
    files,
  )
}

describe('decodeProjectUpload', () => {
  it('liest Kopf und Quellen', () => {
    const u = decodeProjectUpload(upload())
    assert.equal(u.name, 'Vertrag')
    assert.equal(u.pageCount, 3)
    assert.equal(u.sources.length, 2)
    assert.deepEqual(u.sources[0]?.data, PDF_A)
    assert.deepEqual(u.sources[1]?.data, PDF_B)
    assert.equal(u.sources[1]?.name, 'datei-1.pdf')
    assert.deepEqual(u.state, { version: 1, pages: [{ id: 'page_1' }] })
  })

  it('lehnt falsches Format, fehlende/überzählige Bytes und Nicht-PDFs ab', () => {
    assert.throws(() => decodeProjectUpload(Buffer.from('XXXX\0\0\0\0')), ProjectError)
    const ok = upload()
    assert.throws(() => decodeProjectUpload(ok.subarray(0, ok.length - 1)), /unvollständig/)
    assert.throws(() => decodeProjectUpload(Buffer.concat([ok, Buffer.from('x')])), /überzählig/)
    const notPdf = Buffer.from('<html>kein pdf</html>')
    assert.throws(() => decodeProjectUpload(upload('x', [notPdf])), /keine PDF/)
    assert.throws(
      () => decodeProjectUpload(encode({ name: 'x', pageCount: 1, state: {}, sources: [] }, [])),
      /keine PDF-Datei/,
    )
    assert.throws(
      () =>
        decodeProjectUpload(
          encode({ name: 'x', pageCount: 1, state: [], sources: [{ size: 5, pageCount: 1 }] }, []),
        ),
      /Projektzustand/,
    )
  })

  it('bereinigt Namen (Steuerzeichen, Länge, leer)', () => {
    assert.equal(cleanName('  a\nb\t c  ', 'x'), 'a b c')
    assert.equal(cleanName('', 'Ersatz'), 'Ersatz')
    assert.equal(cleanName(42, 'Ersatz'), 'Ersatz')
    assert.equal(cleanName('z'.repeat(500), 'x').length, 200)
    // Pfadzeichen sind im Namen erlaubt: der Name wird nie als Pfad verwendet.
    assert.equal(decodeProjectUpload(upload('../../etc/passwd')).name, '../../etc/passwd')
  })
})

describe('Projektspeicher', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'projekte-'))
  })

  it('speichert, listet, lädt, überschreibt und löscht', async () => {
    let t = Date.parse('2026-12-01T10:00:00Z')
    const store = createProjectStore({ dir, now: () => new Date((t += 1000)) })
    const meta = await store.save(null, decodeProjectUpload(upload('Erstes')))
    assert.ok(isProjectId(meta.id))
    assert.equal(meta.bytes, PDF_A.length + PDF_B.length)
    const files = await readdir(join(dir, meta.id))
    assert.deepEqual(files.sort(), ['meta.json', 'source-0.pdf', 'source-1.pdf', 'state.json'])
    assert.equal((await stat(join(dir, meta.id, 'source-0.pdf'))).mode & 0o777, 0o600)

    const second = await store.save(null, decodeProjectUpload(upload('Zweites', [PDF_B])))
    const list = await store.list()
    assert.deepEqual(
      list.map((p) => p.name),
      ['Zweites', 'Erstes'], // zuletzt geändert zuerst
    )

    const loaded = await store.get(meta.id)
    assert.equal(loaded.name, 'Erstes')
    assert.deepEqual(loaded.state, { version: 1, pages: [{ id: 'page_1' }] })
    const src = await store.source(meta.id, 1)
    assert.deepEqual(await readFile(src.path), PDF_B)

    const updated = await store.save(meta.id, decodeProjectUpload(upload('Umbenannt', [PDF_B])))
    assert.equal(updated.id, meta.id)
    assert.equal(updated.createdAt, meta.createdAt)
    assert.notEqual(updated.updatedAt, meta.updatedAt)
    assert.deepEqual(await readdir(join(dir, meta.id)), ['meta.json', 'source-0.pdf', 'state.json'])
    assert.equal((await store.list())[0]?.name, 'Umbenannt')
    // Keine Temp-/Alt-Ordner übrig.
    assert.deepEqual((await readdir(dir)).sort(), [meta.id, second.id].sort())

    await store.remove(meta.id)
    assert.deepEqual(
      (await store.list()).map((p) => p.id),
      [second.id],
    )
    await assert.rejects(store.get(meta.id), { status: 404 })
  })

  it('verhindert Pfad-Traversal und unbekannte IDs', async () => {
    const store = createProjectStore({ dir })
    for (const id of [
      '..',
      '../x',
      'abc',
      '/etc',
      `${'0'.repeat(8)}-0000-0000-0000-00000000000/`,
    ]) {
      await assert.rejects(store.get(id), { status: 404 })
      await assert.rejects(store.remove(id), { status: 404 })
      await assert.rejects(store.save(id, decodeProjectUpload(upload())), { status: 404 })
    }
    const meta = await store.save(null, decodeProjectUpload(upload()))
    await assert.rejects(store.source(meta.id, 2), { status: 404 })
    await assert.rejects(store.source(meta.id, -1), { status: 404 })
    // Überschreiben eines nicht vorhandenen (gültigen) Projekts legt nichts an.
    await assert.rejects(
      store.save('00000000-0000-4000-8000-000000000000', decodeProjectUpload(upload())),
      { status: 404 },
    )
  })

  it('meldet fehlenden Ordner verständlich (503)', async () => {
    const store = createProjectStore({ dir: join(dir, 'gibt-es-nicht') })
    assert.equal(await store.available(), false)
    await assert.rejects(store.list(), { status: 503 })
  })

  it('überspringt beschädigte Ordner in der Liste', async () => {
    const store = createProjectStore({ dir })
    const meta = await store.save(null, decodeProjectUpload(upload()))
    await rm(join(dir, meta.id, 'meta.json'))
    assert.deepEqual(await store.list(), [])
  })
})

describe('HTTP /api/projects', () => {
  let server: Server
  let base: string
  let dir: string
  const logs: string[] = []

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'projekte-http-'))
    const handler = createHandler({
      config: { ...loadConfig({ ANTHROPIC_API_KEY: 'k' }), projectsMaxBytes: 2_000_000 },
      stream: () => {
        throw new Error('keine KI in diesem Test')
      },
      log: (l) => logs.push(l),
      projects: createProjectStore({ dir }),
    })
    server = createServer((req, res) => void handler(req, res))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())

  const post = (body: Buffer, path = '/api/projects', method: 'POST' | 'PUT' = 'POST') =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(body),
    })

  it('Rundreise: speichern, Liste, laden, PDF holen, überschreiben, löschen', async () => {
    const health = (await (await fetch(`${base}/api/health`)).json()) as { projects: boolean }
    assert.equal(health.projects, true)

    const created = await post(upload('Geheimer Vertrag'))
    assert.equal(created.status, 201)
    const meta = (await created.json()) as { id: string; name: string }
    assert.equal(meta.name, 'Geheimer Vertrag')

    const list = (await (await fetch(`${base}/api/projects`)).json()) as {
      projects: { id: string }[]
    }
    assert.deepEqual(
      list.projects.map((p) => p.id),
      [meta.id],
    )

    const record = (await (await fetch(`${base}/api/projects/${meta.id}`)).json()) as {
      state: unknown
      sources: unknown[]
    }
    assert.deepEqual(record.state, { version: 1, pages: [{ id: 'page_1' }] })
    assert.equal(record.sources.length, 2)

    const pdf = await fetch(`${base}/api/projects/${meta.id}/sources/0`)
    assert.equal(pdf.status, 200)
    assert.equal(pdf.headers.get('content-type'), 'application/pdf')
    assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), PDF_A)

    const put = await post(upload('Neu', [PDF_B]), `/api/projects/${meta.id}`, 'PUT')
    assert.equal(put.status, 200)
    assert.equal(((await put.json()) as { id: string }).id, meta.id)
    assert.equal((await fetch(`${base}/api/projects/${meta.id}/sources/1`)).status, 404)

    const del = await fetch(`${base}/api/projects/${meta.id}`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.equal((await fetch(`${base}/api/projects/${meta.id}`)).status, 404)

    // Keine Projektnamen im Log.
    assert.ok(!logs.join('\n').includes('Geheimer Vertrag'))
  })

  it('Fehlerfälle: Typ, Größe, Format, Methode, Traversal', async () => {
    const json = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(json.status, 415)
    assert.equal((await post(Buffer.alloc(2_000_001, 1))).status, 413)
    assert.equal((await post(Buffer.from('kaputt'))).status, 400)
    assert.equal((await fetch(`${base}/api/projects`, { method: 'DELETE' })).status, 405)
    assert.equal((await fetch(`${base}/api/projects/..%2F..%2Fetc`)).status, 404)
    assert.equal((await fetch(`${base}/api/projects/x/sources/abc`)).status, 404)
    assert.equal((await fetch(`${base}/api/projects/x/y/z/w`)).status, 404)
  })

  it('ohne Projektspeicher: 503', async () => {
    const handler = createHandler({
      config: loadConfig({ ANTHROPIC_API_KEY: 'k' }),
      stream: () => {
        throw new Error('x')
      },
      log: () => {},
    })
    const s = createServer((req, res) => void handler(req, res))
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    try {
      const port = (s.address() as AddressInfo).port
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/projects`)).status, 503)
    } finally {
      s.close()
    }
  })
})

describe('Konfiguration Projekte', () => {
  it('Standardwerte und PROJECTS_DIR', () => {
    const c = loadConfig({ ANTHROPIC_API_KEY: 'k' })
    assert.equal(c.projectsDir, 'data/projekte')
    assert.equal(c.projectsMaxBytes, 150_000_000)
    const d = loadConfig({
      ANTHROPIC_API_KEY: 'k',
      PROJECTS_DIR: '/root/pdf-editor-projekte',
      PROJECTS_MAX_BYTES: '50000000',
    })
    assert.equal(d.projectsDir, '/root/pdf-editor-projekte')
    assert.equal(d.projectsMaxBytes, 50_000_000)
  })
})
