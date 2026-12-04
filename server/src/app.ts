/**
 * HTTP-Schicht (node:http, ohne Framework). nginx leitet
 * /pdf-editor-privat/api/* → http://127.0.0.1:<PORT>/api/* weiter und übernimmt
 * TLS und Zugriffsschutz (Basic Auth). Der Server lauscht nur auf localhost.
 */
import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'

import Anthropic from '@anthropic-ai/sdk'

import { askDocument } from './ask.ts'
import {
  SuggestError,
  trackUsage,
  type CallOptions,
  type StreamFn,
  type UsageMeta,
} from './claude.ts'
import type { Config } from './config.ts'
import { CostRequestError, type CostService } from './costs.ts'
import { suggestFormValues } from './forms.ts'
import { generateDocument } from './generate.ts'
import { decodeProjectUpload, ProjectError, type ProjectStore } from './projects.ts'
import { detectImages } from './images.ts'
import { recognizePage } from './ocr.ts'
import { rewriteText } from './rewrite.ts'
import { suggestRedactions } from './suggest.ts'
import {
  parseAskRequest,
  parseFormRequest,
  parseGenerateRequest,
  parseModel,
  parseOcrRequest,
  parseRewriteRequest,
  parseSuggestRequest,
  ValidationError,
  type PageText,
} from './validate.ts'

export interface AppDeps {
  config: Pick<
    Config,
    'model' | 'models' | 'effort' | 'maxBodyBytes' | 'maxChars' | 'maxAskChars' | 'timeoutMs'
  > &
    Partial<Pick<Config, 'projectsMaxBytes'>>
  stream: StreamFn
  log?: (line: string) => void
  /** Gleichzeitige Analysen (Schutz vor versehentlichem Mehrfachklick/Kosten). */
  maxConcurrent?: number
  /** Kostenrechner (Anthropic-Kosten oder eigene Zählung); fehlt = aus. */
  costs?: CostService & { source?: () => 'anthropic' | 'local' }
  /** Eigene Kostenzählung: erhält Modell/Tokens jeder abgerechneten Anfrage. */
  usage?: { record(meta: UsageMeta): void }
  /** Projektspeicher (Speichern/Öffnen); fehlt = aus. */
  projects?: ProjectStore
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(json)
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const type = req.headers['content-type'] ?? ''
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type muss application/json sein.')
  }
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, 'Anfrage zu groß.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > limit) throw new HttpError(413, 'Anfrage zu groß.')
    chunks.push(buf)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Ungültiges JSON.')
  }
}

/**
 * Liest einen Binär-Body (Projekt speichern). Verlangt Content-Length, damit der
 * Puffer einmal passend angelegt wird (keine Kopie großer PDFs im Speicher).
 */
async function readBinary(req: IncomingMessage, limit: number): Promise<Buffer> {
  const type = req.headers['content-type'] ?? ''
  if (!type.toLowerCase().startsWith('application/octet-stream')) {
    throw new HttpError(415, 'Content-Type muss application/octet-stream sein.')
  }
  const declared = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(declared) || declared <= 0) {
    throw new HttpError(411, 'Content-Length fehlt.')
  }
  if (declared > limit) {
    throw new HttpError(
      413,
      `Das Projekt ist zu groß (höchstens ${Math.floor(limit / 1_000_000)} MB).`,
    )
  }
  const buf = Buffer.allocUnsafe(declared)
  let size = 0
  for await (const chunk of req) {
    const part = chunk as Buffer
    if (size + part.length > declared) throw new HttpError(400, 'Anfrage länger als angegeben.')
    part.copy(buf, size)
    size += part.length
  }
  if (size !== declared) throw new HttpError(400, 'Anfrage unvollständig übertragen.')
  return buf
}

/** Übersetzt Fehler in Status + nutzerfreundliche Meldung (ohne interne Details). */
export function toHttpError(err: unknown, timedOut: boolean): HttpError {
  if (err instanceof HttpError) return err
  if (err instanceof ValidationError) return new HttpError(err.status, err.message)
  if (err instanceof SuggestError) return new HttpError(err.status, err.message)
  if (err instanceof ProjectError) return new HttpError(err.status, err.message)
  if (timedOut)
    return new HttpError(
      504,
      'Die Analyse hat zu lange gedauert. Bitte weniger Seiten auf einmal prüfen.',
    )
  if (err instanceof Anthropic.RateLimitError) {
    return new HttpError(429, 'Die KI ist gerade ausgelastet. Bitte gleich noch einmal versuchen.')
  }
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return new HttpError(500, 'Der Server ist falsch konfiguriert (API-Schlüssel).')
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new HttpError(502, 'Die KI hat die Anfrage abgelehnt.')
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new HttpError(502, 'Die KI ist nicht erreichbar.')
  }
  if (err instanceof Anthropic.APIError) {
    return new HttpError(502, 'Fehler bei der KI-Anfrage.')
  }
  return new HttpError(500, 'Interner Fehler.')
}

/** Fehler der Kostenabfrage → Status + Meldung (ohne interne Details). */
export function costHttpError(err: unknown): HttpError {
  if (err instanceof CostRequestError) return new HttpError(err.status, err.message)
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return new HttpError(
      502,
      'Der Admin-Key (ANTHROPIC_ADMIN_KEY) ist ungültig oder darf keine Kosten lesen.',
    )
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new HttpError(429, 'Zu viele Kostenabfragen. Bitte in einer Minute erneut versuchen.')
  }
  return new HttpError(502, 'Die Kosten konnten nicht von Anthropic geladen werden.')
}

export function createHandler(deps: AppDeps) {
  const log = deps.log ?? ((line: string) => console.log(line))
  const maxConcurrent = deps.maxConcurrent ?? 2
  let running = 0

  const countChars = (pages: readonly PageText[]) =>
    pages.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.length, 0), 0)

  /**
   * Führt einen KI-Endpunkt aus: Body lesen, Abbruch (Client weg / Zeitlimit),
   * Begrenzung gleichzeitiger Aufrufe, Fehler → verständliche Meldung.
   * Das Modell kommt aus dem Feld `model` (Allowlist) oder ist das Standardmodell.
   * Die Antwort enthält `meta` mit dem tatsächlich verwendeten Modell und den Tokens.
   * `run` liefert die Antwort und eine Log-Zeile – bewusst ohne Dokumentinhalt.
   */
  async function aiEndpoint(
    name: string,
    req: IncomingMessage,
    res: ServerResponse,
    run: (
      body: unknown,
      ctx: { stream: StreamFn; opts: CallOptions },
    ) => Promise<{ body: Record<string, unknown>; log: string }>,
  ): Promise<void> {
    if (running >= maxConcurrent) {
      send(res, 429, { error: 'Es läuft bereits eine KI-Anfrage. Bitte warten.' })
      return
    }
    running++
    const started = Date.now()
    const client = new AbortController()
    // Browser bricht ab (Seite geschlossen, „Abbrechen“) → KI-Aufruf ebenfalls abbrechen.
    res.on('close', () => {
      if (!res.writableFinished) client.abort()
    })
    const timeout = AbortSignal.timeout(deps.config.timeoutMs)
    const signal = AbortSignal.any([client.signal, timeout])
    const tracked = trackUsage(deps.stream)
    try {
      const body = await readJson(req, deps.config.maxBodyBytes)
      const model = parseModel(body, deps.config.models, deps.config.model)
      const result = await run(body, {
        stream: tracked.stream,
        opts: { model, effort: deps.config.effort, signal },
      })
      const meta = tracked.meta()
      send(res, 200, { ...result.body, meta })
      log(
        `${name} ok ${result.log} model=${meta?.model ?? model} in=${meta?.inputTokens ?? 0} out=${meta?.outputTokens ?? 0} ms=${Date.now() - started}`,
      )
    } catch (err) {
      if (client.signal.aborted) {
        log(`${name} abgebrochen (Client) ms=${Date.now() - started}`)
        return
      }
      const httpErr = toHttpError(err, timeout.aborted)
      log(
        `${name} fehler status=${httpErr.status} ms=${Date.now() - started} ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
      )
      send(res, httpErr.status, { error: httpErr.message })
    } finally {
      running--
      // Abgerechnet ist, was Claude geantwortet hat – auch wenn die Antwort danach
      // verworfen wurde (z. B. Validierung, Abbruch).
      const meta = tracked.meta()
      if (meta) {
        try {
          deps.usage?.record(meta)
        } catch (err) {
          log(`usage: Zählen fehlgeschlagen: ${String(err)}`)
        }
      }
    }
  }

  async function costsEndpoint(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'Methode nicht erlaubt.' })
      return
    }
    if (!deps.costs) {
      send(res, 503, {
        error: 'Kostenrechner nicht eingerichtet (ANTHROPIC_ADMIN_KEY fehlt auf dem Server).',
        configured: false,
      })
      return
    }
    const started = Date.now()
    try {
      const report = await deps.costs.get(
        url.searchParams.get('from'),
        url.searchParams.get('refresh') === '1',
      )
      send(res, 200, report)
      log(`costs ok from=${report.from} days=${report.days.length} ms=${Date.now() - started}`)
    } catch (err) {
      const httpErr = costHttpError(err)
      log(
        `costs fehler status=${httpErr.status} ms=${Date.now() - started} ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
      )
      send(res, httpErr.status, { error: httpErr.message })
    }
  }

  /** Standard: 150 MB (PROJECTS_MAX_BYTES), passend zu client_max_body_size in nginx. */
  const projectsMaxBytes = deps.config.projectsMaxBytes ?? 150_000_000
  let savingProject = false

  /**
   * Projekte (Speichern/Öffnen):
   *   GET    /api/projects                     Liste
   *   POST   /api/projects                     neu speichern (Binärformat, siehe projects.ts)
   *   GET    /api/projects/<id>                Zustand + Metadaten
   *   PUT    /api/projects/<id>                überschreiben
   *   DELETE /api/projects/<id>                löschen
   *   GET    /api/projects/<id>/sources/<n>    Original-PDF n
   * Logs enthalten nur IDs und Größen, keine Namen oder Inhalte.
   */
  async function projectsEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    parts: string[],
  ): Promise<void> {
    const store = deps.projects
    if (!store) {
      send(res, 503, { error: 'Projektspeicher ist auf dem Server nicht eingerichtet.' })
      return
    }
    const method = req.method ?? 'GET'
    const [id, sub, index, ...rest] = parts
    const started = Date.now()
    try {
      if (id === undefined) {
        if (method === 'GET') {
          send(res, 200, { projects: await store.list() })
          return
        }
        if (method === 'POST') {
          await saveProject(null)
          return
        }
      } else if (sub === undefined) {
        if (method === 'GET') {
          send(res, 200, await store.get(id))
          return
        }
        if (method === 'PUT') {
          await saveProject(id)
          return
        }
        if (method === 'DELETE') {
          await store.remove(id)
          log(`projects delete ok id=${id}`)
          send(res, 200, { ok: true })
          return
        }
      } else if (sub === 'sources' && index !== undefined && rest.length === 0) {
        if (!/^\d{1,3}$/.test(index)) throw new ProjectError('Quelle nicht gefunden.', 404)
        if (method === 'GET') {
          const file = await store.source(id, Number(index))
          await streamPdf(res, file)
          return
        }
      } else {
        throw new ProjectError('Nicht gefunden.', 404)
      }
      send(res, 405, { error: 'Methode nicht erlaubt.' })
    } catch (err) {
      const httpErr = toHttpError(err, false)
      log(
        `projects fehler ${method} status=${httpErr.status} ms=${Date.now() - started} ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
      )
      send(res, httpErr.status, { error: httpErr.message })
    }

    async function saveProject(target: string | null): Promise<void> {
      if (savingProject) {
        send(res, 429, { error: 'Es wird bereits ein Projekt gespeichert. Bitte kurz warten.' })
        return
      }
      savingProject = true
      try {
        const upload = decodeProjectUpload(await readBinary(req, projectsMaxBytes))
        const meta = await store!.save(target, upload)
        log(
          `projects save ok id=${meta.id} ${target ? 'update' : 'new'} sources=${meta.sources.length} pages=${meta.pageCount} bytes=${meta.bytes} ms=${Date.now() - started}`,
        )
        send(res, target ? 200 : 201, meta)
      } finally {
        savingProject = false
      }
    }
  }

  function streamPdf(res: ServerResponse, file: { path: string; size: number }): Promise<void> {
    return new Promise((resolve) => {
      const stream = createReadStream(file.path)
      stream.once('open', () => {
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': file.size,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        stream.pipe(res)
      })
      stream.once('error', (err) => {
        log(`projects stream fehler ${err.message}`)
        if (res.headersSent) res.destroy()
        else send(res, 500, { error: 'Die PDF-Datei des Projekts ist nicht lesbar.' })
        resolve()
      })
      res.once('close', () => {
        stream.destroy()
        resolve()
      })
    })
  }

  const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>> = {
    '/api/redaction-suggestions': (req, res) =>
      aiEndpoint('suggest', req, res, async (body, { stream, opts }) => {
        const input = parseSuggestRequest(body, deps.config.maxChars)
        const findings = await suggestRedactions(stream, input, opts)
        return {
          body: { findings },
          log: `pages=${input.pages.length} chars=${countChars(input.pages)} findings=${findings.length}`,
        }
      }),
    '/api/ask': (req, res) =>
      aiEndpoint('ask', req, res, async (body, { stream, opts }) => {
        const input = parseAskRequest(body, deps.config.maxAskChars)
        const answer = await askDocument(stream, input, opts)
        return {
          body: { answer },
          log: `pages=${input.pages.length} chars=${countChars(input.pages)} turns=${input.messages.length}`,
        }
      }),
    '/api/form-suggestions': (req, res) =>
      aiEndpoint('form', req, res, async (body, { stream, opts }) => {
        const input = parseFormRequest(body, deps.config.maxChars)
        const suggestions = await suggestFormValues(stream, input, opts)
        return {
          body: { suggestions },
          log: `fields=${input.fields.length} pages=${input.pages.length} suggestions=${suggestions.length}`,
        }
      }),
    '/api/ocr': (req, res) =>
      aiEndpoint('ocr', req, res, async (body, { stream, opts }) => {
        const input = parseOcrRequest(body)
        const lines = await recognizePage(stream, input, opts)
        return {
          body: { lines },
          log: `size=${input.width}x${input.height} bytes=${input.image.length} lines=${lines.length}`,
        }
      }),
    '/api/generate-document': (req, res) =>
      aiEndpoint('generate', req, res, async (body, { stream, opts }) => {
        const input = parseGenerateRequest(body)
        const document = await generateDocument(stream, input, opts)
        return {
          body: { document },
          log: `format=${input.format}:${input.orientation} prompt=${input.prompt.length} blocks=${document.blocks.length}`,
        }
      }),
    '/api/detect-images': (req, res) =>
      aiEndpoint('images', req, res, async (body, { stream, opts }) => {
        const input = parseOcrRequest(body)
        const regions = await detectImages(stream, input, opts)
        return {
          body: { regions },
          log: `size=${input.width}x${input.height} bytes=${input.image.length} regions=${regions.length}`,
        }
      }),
    '/api/rewrite': (req, res) =>
      aiEndpoint('rewrite', req, res, async (body, { stream, opts }) => {
        const input = parseRewriteRequest(body)
        const text = await rewriteText(stream, input, opts)
        return {
          body: { text },
          log: `mode=${input.mode}${input.language ? `:${input.language}` : ''} chars=${input.text.length}`,
        }
      }),
  }

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      if (url.pathname === '/api/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { error: 'Methode nicht erlaubt.' })
          return
        }
        send(res, 200, {
          ok: true,
          model: deps.config.model,
          models: deps.config.models,
          costs: !!deps.costs,
          costSource: deps.costs?.source?.() ?? null,
          projects: deps.projects ? await deps.projects.available() : false,
        })
        return
      }
      if (url.pathname === '/api/costs') {
        await costsEndpoint(req, res, url)
        return
      }
      if (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')) {
        const parts = url.pathname.slice('/api/projects'.length).split('/').filter(Boolean)
        await projectsEndpoint(req, res, parts)
        return
      }
      const route = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : undefined
      if (route) {
        if (req.method !== 'POST') {
          send(res, 405, { error: 'Methode nicht erlaubt.' })
          return
        }
        await route(req, res)
        return
      }
      send(res, 404, { error: 'Nicht gefunden.' })
    } catch (err) {
      log(`unerwarteter Fehler: ${err instanceof Error ? err.stack : String(err)}`)
      send(res, 500, { error: 'Interner Fehler.' })
    }
  }
}
