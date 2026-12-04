/**
 * Projekte auf dem Server (nur privater Build): <base>api/projects hinter nginx
 * (Basic Auth). Siehe server/src/projects.ts für Ablage und Format.
 */
const API_BASE = `${import.meta.env.BASE_URL}api/projects`

/** Zeitlimit für Laden/Speichern (große PDFs über langsame Leitung). */
export const PROJECT_TIMEOUT_MS = 180_000

export interface ProjectSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  pageCount: number
  /** Summe der PDF-Größen in Bytes. */
  bytes: number
  sources: { name: string; pageCount: number; size: number }[]
}

export interface ProjectRecord extends ProjectSummary {
  /** Ungeprüfter Zustand; siehe parseProjectState. */
  state: unknown
}

export class ProjectApiError extends Error {
  readonly status: number
  readonly cause: unknown
  constructor(message: string, status: number, options?: { cause?: unknown }) {
    super(message)
    this.name = 'ProjectApiError'
    this.status = status
    this.cause = options?.cause
  }
}

function messageForStatus(status: number, serverMessage: string | undefined): string {
  if (status === 401) return 'Anmeldung abgelaufen. Bitte die Seite neu laden und erneut anmelden.'
  if (serverMessage) return serverMessage
  if (status === 404) return 'Projekt nicht gefunden.'
  if (status === 413) return 'Das Projekt ist zu groß für den Server.'
  if (status === 502 || status === 503) return 'Der Projektspeicher ist nicht erreichbar.'
  return `Anfrage fehlgeschlagen (HTTP ${status}).`
}

async function request(
  path: string,
  init: RequestInit,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(PROJECT_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetchFn(`${API_BASE}${path}`, {
      ...init,
      credentials: 'same-origin',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch (err) {
    if (signal?.aborted) throw err
    if (timeout.aborted) {
      throw new ProjectApiError('Die Anfrage hat zu lange gedauert.', 504, { cause: err })
    }
    throw new ProjectApiError('Server nicht erreichbar. Läuft das Backend?', 0, { cause: err })
  }
  if (!res.ok) {
    let serverMessage: string | undefined
    try {
      const body = (await res.json()) as { error?: unknown }
      if (typeof body?.error === 'string') serverMessage = body.error
    } catch {
      // z. B. HTML-Fehlerseite von nginx (413 bei zu großem Upload)
    }
    throw new ProjectApiError(messageForStatus(res.status, serverMessage), res.status)
  }
  return res
}

async function json(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch (err) {
    throw new ProjectApiError('Unerwartete Antwort vom Server.', 502, { cause: err })
  }
}

function isSummary(v: unknown): v is ProjectSummary {
  const p = v as Partial<ProjectSummary> | null
  return (
    !!p &&
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.updatedAt === 'string' &&
    typeof p.createdAt === 'string' &&
    typeof p.pageCount === 'number' &&
    typeof p.bytes === 'number' &&
    Array.isArray(p.sources)
  )
}

function summary(v: unknown): ProjectSummary {
  if (!isSummary(v)) throw new ProjectApiError('Unerwartete Antwort vom Server.', 502)
  return v
}

/** Alle gespeicherten Projekte, zuletzt geänderte zuerst. */
export async function listProjects(fetchFn: typeof fetch = fetch): Promise<ProjectSummary[]> {
  const body = (await json(await request('', { method: 'GET' }, fetchFn))) as {
    projects?: unknown
  }
  if (!Array.isArray(body?.projects)) {
    throw new ProjectApiError('Unerwartete Antwort vom Server.', 502)
  }
  return body.projects.filter(isSummary)
}

export async function fetchProject(
  id: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ProjectRecord> {
  const body = await json(
    await request(`/${encodeURIComponent(id)}`, { method: 'GET' }, fetchFn, signal),
  )
  const meta = summary(body)
  return { ...meta, state: (body as { state?: unknown }).state }
}

/** Original-PDF Nummer `index` (0-basiert) eines Projekts. */
export async function fetchProjectSource(
  id: string,
  index: number,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const res = await request(
    `/${encodeURIComponent(id)}/sources/${index}`,
    { method: 'GET' },
    fetchFn,
    signal,
  )
  return new Uint8Array(await res.arrayBuffer())
}

/** Speichert neu (`id` = null) oder überschreibt ein vorhandenes Projekt. */
export async function saveProject(
  id: string | null,
  body: Blob,
  fetchFn: typeof fetch = fetch,
): Promise<ProjectSummary> {
  const res = await request(
    id ? `/${encodeURIComponent(id)}` : '',
    {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
    },
    fetchFn,
  )
  return summary(await json(res))
}

export async function deleteProject(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await request(`/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn)
}
