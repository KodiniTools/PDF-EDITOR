/**
 * Projekte speichern und öffnen (nur privater Build). Ein Projekt ist der
 * bearbeitbare Stand: Original-PDFs + Seiten/Elemente + geänderte Formularwerte.
 * Es liegt auf dem Server (PROJECTS_DIR, auf dem VPS /root/pdf-editor-projekte).
 */
import { defineStore } from 'pinia'
import { computed, nextTick, ref, watch } from 'vue'

import { useDocumentStore } from '@/stores/document'

import {
  deleteProject,
  fetchProject,
  fetchProjectSource,
  listProjects,
  ProjectApiError,
  saveProject,
  type ProjectSummary,
} from '../projects/api'
import {
  encodeProject,
  parseProjectState,
  PROJECT_STATE_VERSION,
  ProjectFormatError,
  type ProjectState,
} from '../projects/format'
import { useFormStore } from './forms'

export type ProjectStatus = 'idle' | 'listing' | 'saving' | 'loading' | 'deleting'

/** Vorschlag für den Projektnamen: Dateiname ohne Endung. */
export function defaultProjectName(fileName: string): string {
  return fileName.replace(/\.(pdf|jpe?g|png|webp|gif)$/i, '').trim() || 'Unbenanntes Projekt'
}

function messageOf(err: unknown, fallback: string): string {
  if (err instanceof ProjectApiError || err instanceof ProjectFormatError) return err.message
  if (err instanceof Error && err.name === 'PdfEditorError') return err.message
  return fallback
}

export const useProjectStore = defineStore('privateProjects', () => {
  const doc = useDocumentStore()
  const forms = useFormStore()

  const projects = ref<ProjectSummary[]>([])
  /** Projekt, aus dem das geöffnete Dokument stammt bzw. unter dem es gespeichert wurde. */
  const current = ref<{ id: string; name: string } | null>(null)
  const status = ref<ProjectStatus>('idle')
  const error = ref<string | null>(null)
  /** Zeitpunkt des letzten erfolgreichen Speicherns (für die Anzeige). */
  const savedAt = ref<string | null>(null)
  const busy = computed(() => status.value !== 'idle')

  // Dokument geschlossen: Es gehört zu keinem Projekt mehr.
  watch(
    () => doc.hasDocument,
    (has) => {
      if (!has && status.value !== 'loading') {
        current.value = null
        savedAt.value = null
      }
    },
  )

  /** Namensvorschlag: aktuelles Projekt, sonst erste verwendete Datei ohne Endung. */
  function suggestedName(): string {
    if (current.value) return current.value.name
    const first = doc.pages[0]
    const source = doc.sources.find((s) => s.id === first?.sourceId)
    return defaultProjectName(source?.name ?? '')
  }

  async function refresh(): Promise<void> {
    if (busy.value) return
    status.value = 'listing'
    error.value = null
    try {
      projects.value = await listProjects()
    } catch (err) {
      console.error('[pdf-editor] Projektliste:', err)
      error.value = messageOf(err, 'Die Projekte konnten nicht geladen werden.')
    } finally {
      status.value = 'idle'
    }
  }

  /**
   * Speichert das geöffnete Dokument. Ohne `asNew` wird das aktuelle Projekt
   * überschrieben (falls es eines gibt), sonst ein neues angelegt.
   */
  async function save(name: string, asNew = false): Promise<boolean> {
    if (busy.value || doc.busy || !doc.hasDocument) return false
    status.value = 'saving'
    error.value = null
    try {
      const snapshot = doc.documentSnapshot()
      const state: ProjectState = {
        version: PROJECT_STATE_VERSION,
        sources: snapshot.sources.map(({ id, name: n, pageCount }) => ({ id, name: n, pageCount })),
        pages: snapshot.pages,
        selectedPageId: snapshot.selectedPageId,
        formValues: { ...forms.values },
      }
      const projectName = name.trim() || suggestedName()
      const body = encodeProject(
        {
          name: projectName,
          pageCount: snapshot.pages.length,
          state,
          sources: snapshot.sources.map((s) => ({
            name: s.name,
            pageCount: s.pageCount,
            size: s.bytes.byteLength,
          })),
        },
        snapshot.sources.map((s) => s.bytes),
      )
      const target = asNew ? null : (current.value?.id ?? null)
      const meta = await saveProject(target, body)
      current.value = { id: meta.id, name: meta.name }
      savedAt.value = meta.updatedAt
      projects.value = [meta, ...projects.value.filter((p) => p.id !== meta.id)]
      doc.markSaved()
      return true
    } catch (err) {
      console.error('[pdf-editor] Projekt speichern:', err)
      error.value = messageOf(err, 'Das Projekt konnte nicht gespeichert werden.')
      // Projekt wurde inzwischen gelöscht: beim nächsten Mal neu anlegen.
      if (err instanceof ProjectApiError && err.status === 404) current.value = null
      return false
    } finally {
      status.value = 'idle'
    }
  }

  /** Öffnet ein Projekt; das geöffnete Dokument wird ersetzt. */
  async function open(id: string): Promise<boolean> {
    if (busy.value || doc.busy) return false
    status.value = 'loading'
    error.value = null
    try {
      const record = await fetchProject(id)
      const state = parseProjectState(record.state, record.sources.length)
      const files: Uint8Array[] = []
      for (const [i] of record.sources.entries()) files.push(await fetchProjectSource(id, i))
      await doc.restoreDocument({
        sources: state.sources.map((s, i) => ({ ...s, bytes: files[i]! })),
        pages: state.pages,
        selectedPageId: state.selectedPageId,
      })
      // Formular-Store leert sich beim Schließen (Watcher); erst danach die Werte setzen.
      await nextTick()
      forms.values = { ...state.formValues }
      if (Object.keys(state.formValues).length > 0) await forms.detect(true)
      current.value = { id: record.id, name: record.name }
      savedAt.value = record.updatedAt
      return true
    } catch (err) {
      console.error('[pdf-editor] Projekt öffnen:', err)
      error.value = messageOf(err, 'Das Projekt konnte nicht geöffnet werden.')
      if (!doc.hasDocument) {
        current.value = null
        savedAt.value = null
      }
      return false
    } finally {
      status.value = 'idle'
    }
  }

  async function remove(id: string): Promise<boolean> {
    if (busy.value) return false
    status.value = 'deleting'
    error.value = null
    try {
      await deleteProject(id)
      projects.value = projects.value.filter((p) => p.id !== id)
      if (current.value?.id === id) {
        current.value = null
        savedAt.value = null
      }
      return true
    } catch (err) {
      console.error('[pdf-editor] Projekt löschen:', err)
      error.value = messageOf(err, 'Das Projekt konnte nicht gelöscht werden.')
      return false
    } finally {
      status.value = 'idle'
    }
  }

  return {
    projects,
    current,
    status,
    error,
    savedAt,
    busy,
    suggestedName,
    refresh,
    save,
    open,
    remove,
  }
})
