/**
 * Projektspeicher (nur private Variante): bearbeitbare Projekte – Original-PDFs plus
 * Seiten/Elemente als JSON – dauerhaft auf dem Server ablegen, auflisten, laden, löschen.
 *
 * Ablage (PROJECTS_DIR, auf dem VPS /root/pdf-editor-projekte, siehe systemd-Unit):
 *   <dir>/<uuid>/meta.json        Name, Zeitstempel, Seitenzahl, Quellen (klein, für die Liste)
 *   <dir>/<uuid>/state.json       Zustand des Editors (Seiten, Elemente, Formularwerte)
 *   <dir>/<uuid>/source-<n>.pdf   Original-PDFs in Reihenfolge der Quellen
 *
 * Pfade entstehen nur aus serverseitig erzeugten UUIDs und Indizes – nie aus
 * Eingaben des Browsers (kein Pfad-Traversal). Speichern ist atomar: neuer Stand
 * in einem Temp-Ordner, dann Umbenennen.
 *
 * Übertragungsformat beim Speichern (application/octet-stream, siehe
 * src/private/projects/format.ts im Frontend):
 *   "KPE1" | uint32 BE Länge des Kopfs | Kopf (UTF-8-JSON) | PDF-Bytes der Quellen hintereinander
 *   Kopf: { name, pageCount, state, sources: [{ name, pageCount, size }] }
 */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const PROJECT_MAGIC = 'KPE1'
export const MAX_SOURCES = 50
export const MAX_NAME_LENGTH = 200
const MAX_PAGES = 10_000

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export class ProjectError extends Error {
  override name = 'ProjectError'
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export interface ProjectSourceMeta {
  name: string
  pageCount: number
  size: number
}

export interface ProjectMeta {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  pageCount: number
  /** Summe der PDF-Größen in Bytes. */
  bytes: number
  sources: ProjectSourceMeta[]
}

export interface ProjectRecord extends ProjectMeta {
  state: Record<string, unknown>
}

export interface ProjectUpload {
  name: string
  pageCount: number
  state: Record<string, unknown>
  sources: (ProjectSourceMeta & { data: Buffer })[]
}

export function isProjectId(id: string): boolean {
  return ID.test(id)
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isCount = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max

/** Name ohne Steuerzeichen, Leerraum zusammengefasst, gekürzt. Leer → Ersatzname. */
export function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const name = [...raw]
    .map((ch) => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
  return name || fallback
}

function looksLikePdf(data: Buffer): boolean {
  return data.subarray(0, 1024).includes('%PDF-')
}

/** Zerlegt und prüft den hochgeladenen Projektstand (siehe Kopfkommentar). */
export function decodeProjectUpload(buf: Buffer): ProjectUpload {
  if (buf.length < 8 || buf.subarray(0, 4).toString('latin1') !== PROJECT_MAGIC) {
    throw new ProjectError('Unbekanntes Projektformat.')
  }
  const headerLength = buf.readUInt32BE(4)
  const headerEnd = 8 + headerLength
  if (headerLength === 0 || headerEnd > buf.length) {
    throw new ProjectError('Projektdaten sind unvollständig.')
  }
  let header: unknown
  try {
    header = JSON.parse(buf.subarray(8, headerEnd).toString('utf8'))
  } catch {
    throw new ProjectError('Projektdaten sind beschädigt (Kopf).')
  }
  if (!isObject(header)) throw new ProjectError('Projektdaten sind beschädigt (Kopf).')
  if (!isObject(header.state)) throw new ProjectError('Der Projektzustand fehlt.')
  if (!isCount(header.pageCount, MAX_PAGES)) {
    throw new ProjectError('Ein Projekt braucht mindestens eine Seite.')
  }
  const rawSources = header.sources
  if (!Array.isArray(rawSources) || rawSources.length === 0) {
    throw new ProjectError('Das Projekt enthält keine PDF-Datei.')
  }
  if (rawSources.length > MAX_SOURCES) {
    throw new ProjectError(`Höchstens ${MAX_SOURCES} Quelldateien pro Projekt.`)
  }
  let offset = headerEnd
  const sources: ProjectUpload['sources'] = []
  for (const [i, s] of rawSources.entries()) {
    if (!isObject(s) || !isCount(s.pageCount, MAX_PAGES)) {
      throw new ProjectError(`Quelle ${i + 1}: ungültige Angaben.`)
    }
    if (typeof s.size !== 'number' || !Number.isSafeInteger(s.size) || s.size < 8) {
      throw new ProjectError(`Quelle ${i + 1}: ungültige Größe.`)
    }
    const end = offset + s.size
    if (end > buf.length) throw new ProjectError('Projektdaten sind unvollständig.')
    const data = buf.subarray(offset, end)
    if (!looksLikePdf(data)) throw new ProjectError(`Quelle ${i + 1} ist keine PDF-Datei.`)
    sources.push({
      name: cleanName(s.name, `Dokument ${i + 1}.pdf`),
      pageCount: s.pageCount,
      size: s.size,
      data,
    })
    offset = end
  }
  if (offset !== buf.length) throw new ProjectError('Projektdaten haben überzählige Bytes.')
  return {
    name: cleanName(header.name, 'Unbenanntes Projekt'),
    pageCount: header.pageCount,
    state: header.state,
    sources,
  }
}

function parseMeta(raw: string, id: string): ProjectMeta | null {
  let m: unknown
  try {
    m = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(m) || m.id !== id || typeof m.name !== 'string') return null
  if (typeof m.createdAt !== 'string' || typeof m.updatedAt !== 'string') return null
  if (!Array.isArray(m.sources)) return null
  const sources: ProjectSourceMeta[] = []
  for (const s of m.sources) {
    if (!isObject(s) || typeof s.name !== 'string') return null
    if (!isCount(s.pageCount, MAX_PAGES) || typeof s.size !== 'number') return null
    sources.push({ name: s.name, pageCount: s.pageCount, size: s.size })
  }
  return {
    id,
    name: m.name,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    pageCount: typeof m.pageCount === 'number' ? m.pageCount : 0,
    bytes: sources.reduce((n, s) => n + s.size, 0),
    sources,
  }
}

export interface ProjectStore {
  /** Projektordner vorhanden und beschreibbar? */
  available(): Promise<boolean>
  list(): Promise<ProjectMeta[]>
  get(id: string): Promise<ProjectRecord>
  /** Pfad und Größe einer Quell-PDF (zum Streamen). */
  source(id: string, index: number): Promise<{ path: string; size: number }>
  /** id = null legt ein neues Projekt an, sonst wird das vorhandene überschrieben. */
  save(id: string | null, upload: ProjectUpload): Promise<ProjectMeta>
  remove(id: string): Promise<void>
}

export function createProjectStore(opts: {
  dir: string
  now?: () => Date
  newId?: () => string
}): ProjectStore {
  const dir = opts.dir
  const now = opts.now ?? (() => new Date())
  const newId = opts.newId ?? randomUUID
  // Schreibvorgänge nacheinander (Speichern/Löschen desselben Projekts gleichzeitig).
  let queue: Promise<unknown> = Promise.resolve()
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  function projectDir(id: string): string {
    if (!isProjectId(id)) throw new ProjectError('Projekt nicht gefunden.', 404)
    return join(dir, id)
  }

  async function ensureDir(): Promise<void> {
    try {
      await access(dir, constants.R_OK | constants.W_OK | constants.X_OK)
    } catch {
      throw new ProjectError(
        'Der Projektordner auf dem Server fehlt oder ist nicht beschreibbar.',
        503,
      )
    }
  }

  async function readMeta(id: string): Promise<ProjectMeta> {
    let raw: string
    try {
      raw = await readFile(join(projectDir(id), 'meta.json'), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ProjectError('Projekt nicht gefunden.', 404)
      }
      throw err
    }
    const meta = parseMeta(raw, id)
    if (!meta) throw new ProjectError('Die Projektdatei ist beschädigt.', 500)
    return meta
  }

  return {
    async available() {
      try {
        await ensureDir()
        return true
      } catch {
        return false
      }
    },

    async list() {
      await ensureDir()
      const entries = await readdir(dir, { withFileTypes: true })
      const metas: ProjectMeta[] = []
      for (const e of entries) {
        if (!e.isDirectory() || !isProjectId(e.name)) continue
        try {
          metas.push(await readMeta(e.name))
        } catch {
          // Unvollständige/beschädigte Ordner überspringen, statt die Liste zu blockieren.
        }
      }
      return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },

    async get(id) {
      await ensureDir()
      const meta = await readMeta(id)
      let state: unknown
      try {
        state = JSON.parse(await readFile(join(projectDir(id), 'state.json'), 'utf8'))
      } catch {
        throw new ProjectError('Die Projektdatei ist beschädigt.', 500)
      }
      if (!isObject(state)) throw new ProjectError('Die Projektdatei ist beschädigt.', 500)
      return { ...meta, state }
    },

    async source(id, index) {
      await ensureDir()
      const meta = await readMeta(id)
      if (!Number.isInteger(index) || index < 0 || index >= meta.sources.length) {
        throw new ProjectError('Quelle nicht gefunden.', 404)
      }
      const path = join(projectDir(id), `source-${index}.pdf`)
      try {
        const s = await stat(path)
        return { path, size: s.size }
      } catch {
        throw new ProjectError('Die PDF-Datei des Projekts fehlt.', 500)
      }
    },

    save(id, upload) {
      return exclusive(async () => {
        await ensureDir()
        const timestamp = now().toISOString()
        let projectId: string
        let createdAt = timestamp
        if (id === null) {
          projectId = newId()
          if (!isProjectId(projectId)) throw new Error('newId lieferte keine UUID')
        } else {
          projectId = id
          createdAt = (await readMeta(id)).createdAt // 404, wenn es das Projekt nicht gibt
        }
        const sources = upload.sources.map(({ name, pageCount, size }) => ({
          name,
          pageCount,
          size,
        }))
        const meta: ProjectMeta = {
          id: projectId,
          name: upload.name,
          createdAt,
          updatedAt: timestamp,
          pageCount: upload.pageCount,
          bytes: sources.reduce((n, s) => n + s.size, 0),
          sources,
        }

        const tmp = join(dir, `.tmp-${randomUUID()}`)
        const old = join(dir, `.old-${randomUUID()}`)
        const target = projectDir(projectId)
        await mkdir(tmp, { mode: 0o700 })
        try {
          for (const [i, s] of upload.sources.entries()) {
            await writeFile(join(tmp, `source-${i}.pdf`), s.data, { mode: 0o600 })
          }
          await writeFile(join(tmp, 'state.json'), JSON.stringify(upload.state), { mode: 0o600 })
          // meta.json zuletzt: Ein Ordner ohne meta.json gilt nie als Projekt.
          await writeFile(join(tmp, 'meta.json'), JSON.stringify(meta, null, 2), { mode: 0o600 })
          const replacing = id !== null
          if (replacing) await rename(target, old)
          try {
            await rename(tmp, target)
          } catch (err) {
            if (replacing) await rename(old, target).catch(() => {})
            throw err
          }
          if (replacing) await rm(old, { recursive: true, force: true })
        } catch (err) {
          await rm(tmp, { recursive: true, force: true }).catch(() => {})
          throw err
        }
        return meta
      })
    },

    remove(id) {
      return exclusive(async () => {
        await ensureDir()
        await readMeta(id) // 404, wenn es das Projekt nicht gibt
        const trash = join(dir, `.old-${randomUUID()}`)
        await rename(projectDir(id), trash)
        await rm(trash, { recursive: true, force: true })
      })
    },
  }
}
