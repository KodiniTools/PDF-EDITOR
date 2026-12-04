/**
 * Projektformat (nur privater Build): bearbeitbarer Stand des Editors zum Speichern
 * auf dem Server (server/src/projects.ts).
 *
 * Übertragung als ein Binär-Body, damit große PDFs nicht als Base64 aufgebläht werden:
 *   "KPE1" | uint32 BE Länge des Kopfs | Kopf (UTF-8-JSON) | PDF-Bytes der Quellen
 */
import type { Annotation, PageRef, SourceDocument } from '@/types/pdf'

export const PROJECT_MAGIC = 'KPE1'
export const PROJECT_STATE_VERSION = 1

export type FormValue = string | boolean

/** Gespeicherter Zustand (state.json auf dem Server). */
export interface ProjectState {
  version: typeof PROJECT_STATE_VERSION
  /** Quellen in derselben Reihenfolge wie die PDF-Dateien des Projekts. */
  sources: SourceDocument[]
  pages: PageRef[]
  selectedPageId: string | null
  /** Geänderte Formularwerte (Schlüssel `${sourceId}|${feldname}`). */
  formValues: Record<string, FormValue>
}

export interface ProjectHeader {
  name: string
  pageCount: number
  state: ProjectState
  sources: { name: string; pageCount: number; size: number }[]
}

export class ProjectFormatError extends Error {
  override name = 'ProjectFormatError'
}

/** Baut den Upload (Blob aus Teilen: die PDF-Bytes werden nicht kopiert). */
export function encodeProject(header: ProjectHeader, files: readonly Uint8Array[]): Blob {
  if (files.length !== header.sources.length) {
    throw new ProjectFormatError('Anzahl der Quellen passt nicht zum Kopf.')
  }
  const head = new TextEncoder().encode(JSON.stringify(header))
  const prefix = new Uint8Array(8)
  prefix.set(new TextEncoder().encode(PROJECT_MAGIC), 0)
  new DataView(prefix.buffer).setUint32(4, head.length, false)
  return new Blob([prefix, head, ...files] as BlobPart[], { type: 'application/octet-stream' })
}

// ---- Prüfung beim Laden ------------------------------------------------------

const ROTATIONS = new Set([0, 90, 180, 270])

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const optional = (v: unknown, check: (x: unknown) => boolean) => v === undefined || check(v)

function validAnnotation(a: unknown): a is Annotation {
  if (!isObject(a) || !isStr(a.id) || !isNum(a.x) || !isNum(a.y)) return false
  switch (a.kind) {
    case 'text':
      return (
        isStr(a.text) &&
        isNum(a.fontSize) &&
        a.fontSize > 0 &&
        isStr(a.color) &&
        optional(a.font, isStr) &&
        optional(a.bold, (v) => typeof v === 'boolean') &&
        optional(a.italic, (v) => typeof v === 'boolean') &&
        optional(a.align, (v) => v === 'left' || v === 'center' || v === 'right') &&
        optional(a.letterSpacing, isNum) &&
        optional(a.replacesKey, isStr) &&
        optional(a.coverId, isStr) &&
        optional(a.softBreaks, (v) => Array.isArray(v) && v.every(isNum))
      )
    case 'highlight':
      return isNum(a.width) && isNum(a.height) && isStr(a.color)
    case 'cover':
      return (
        isNum(a.width) &&
        isNum(a.height) &&
        isStr(a.color) &&
        optional(a.redact, (v) => typeof v === 'boolean') &&
        optional(a.solid, (v) => typeof v === 'boolean')
      )
    case 'image':
      return (
        isNum(a.width) &&
        isNum(a.height) &&
        isStr(a.dataUrl) &&
        /^data:image\/(png|jpe?g);base64,/i.test(a.dataUrl)
      )
    default:
      return false
  }
}

function validPage(p: unknown, sourceIds: ReadonlySet<string>): p is PageRef {
  if (!isObject(p) || !isStr(p.id) || !isStr(p.sourceId) || !sourceIds.has(p.sourceId)) {
    return false
  }
  if (!Number.isInteger(p.sourceIndex) || (p.sourceIndex as number) < 0) return false
  const box = p.box
  if (!isObject(box) || ![box.x, box.y, box.width, box.height].every(isNum)) return false
  if (!ROTATIONS.has(p.baseRotation as number) || !ROTATIONS.has(p.rotation as number)) {
    return false
  }
  return Array.isArray(p.annotations) && p.annotations.every(validAnnotation)
}

/**
 * Prüft den vom Server geladenen Zustand gegen das erwartete Format.
 * `sourceCount` ist die Zahl der PDF-Dateien des Projekts.
 */
export function parseProjectState(raw: unknown, sourceCount: number): ProjectState {
  if (!isObject(raw) || raw.version !== PROJECT_STATE_VERSION) {
    throw new ProjectFormatError('Unbekannte Projektversion.')
  }
  const { sources, pages } = raw
  if (!Array.isArray(sources) || sources.length !== sourceCount || sourceCount === 0) {
    throw new ProjectFormatError('Die Quellen des Projekts passen nicht zusammen.')
  }
  const parsedSources: SourceDocument[] = []
  for (const s of sources) {
    if (!isObject(s) || !isStr(s.id) || !isStr(s.name) || !Number.isInteger(s.pageCount)) {
      throw new ProjectFormatError('Eine Quelle des Projekts ist beschädigt.')
    }
    parsedSources.push({ id: s.id, name: s.name, pageCount: s.pageCount as number })
  }
  const ids = new Set(parsedSources.map((s) => s.id))
  if (ids.size !== parsedSources.length) {
    throw new ProjectFormatError('Eine Quelle des Projekts ist doppelt.')
  }
  if (!Array.isArray(pages) || pages.length === 0 || !pages.every((p) => validPage(p, ids))) {
    throw new ProjectFormatError('Die Seiten des Projekts sind beschädigt.')
  }
  const formValues: Record<string, FormValue> = {}
  if (isObject(raw.formValues)) {
    for (const [key, value] of Object.entries(raw.formValues)) {
      if (typeof value === 'string' || typeof value === 'boolean') formValues[key] = value
    }
  }
  return {
    version: PROJECT_STATE_VERSION,
    sources: parsedSources,
    pages: pages as PageRef[],
    selectedPageId: isStr(raw.selectedPageId) ? raw.selectedPageId : null,
    formValues,
  }
}
