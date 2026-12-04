<script setup lang="ts">
/**
 * Projekte speichern und öffnen (nur privater Build). Gespeichert wird der
 * bearbeitbare Stand auf dem Server (/root/pdf-editor-projekte), nicht ein Export.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { useDocumentStore } from '@/stores/document'

import { useProjectStore } from '../stores/projects'

const emit = defineEmits<{ close: [] }>()

const doc = useDocumentStore()
const projects = useProjectStore()

const name = ref(projects.suggestedName())
/** Rückfrage vor Öffnen (ungespeicherte Änderungen) bzw. Löschen. */
const confirmOpen = ref<string | null>(null)
const confirmDelete = ref<string | null>(null)

const canSave = computed(() => doc.hasDocument && !projects.busy && !doc.busy)

function fmtDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
}

function fmtSize(bytes: number): string {
  return bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`
    : `${Math.max(1, Math.round(bytes / 1000)).toLocaleString('de-DE')} kB`
}

async function save(asNew: boolean): Promise<void> {
  if (!canSave.value) return
  if (await projects.save(name.value, asNew)) name.value = projects.current?.name ?? name.value
}

async function open(id: string, confirmed = false): Promise<void> {
  // Auch beim Neuladen desselben Projekts gehen Änderungen seit dem Speichern verloren.
  if (!confirmed && doc.hasDocument && doc.hasUnsavedChanges()) {
    confirmOpen.value = id
    return
  }
  confirmOpen.value = null
  if (await projects.open(id)) emit('close')
}

async function remove(id: string): Promise<void> {
  confirmDelete.value = null
  await projects.remove(id)
}

function close(): void {
  if (projects.status === 'saving' || projects.status === 'loading') return
  emit('close')
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    if (confirmOpen.value || confirmDelete.value) {
      confirmOpen.value = null
      confirmDelete.value = null
    } else close()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  void projects.refresh()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="fixed inset-0 z-50 grid place-items-center pdf-control-scrim p-4" @click.self="close">
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="projects-title"
      class="pdf-control-dialog flex max-h-[90vh] w-full max-w-xl flex-col rounded-xl pdf-control-surface p-5 text-sm shadow-xl"
      data-testid="projects-dialog"
    >
      <div class="flex items-start justify-between gap-2">
        <h2 id="projects-title" class="text-base">Projekte</h2>
        <button
          type="button"
          class="rounded-md border pdf-control-border px-2 py-1 pdf-control-hover disabled:opacity-50"
          :disabled="projects.busy"
          aria-label="Schließen"
          @click="close"
        >
          ✕
        </button>
      </div>
      <p class="mt-1 text-xs pdf-control-muted">
        Gespeichert wird der bearbeitbare Stand (Original-PDFs, Seiten, Elemente, Formularwerte) auf
        dem Server. Später hier öffnen und weiterbearbeiten.
      </p>

      <p
        v-if="projects.error"
        role="alert"
        class="mt-2 whitespace-pre-line pdf-control-error"
        data-testid="projects-error"
      >
        {{ projects.error }}
      </p>

      <form
        v-if="doc.hasDocument"
        class="mt-3 rounded-md pdf-control-raised p-3"
        data-testid="projects-save"
        @submit.prevent="save(false)"
      >
        <label class="flex flex-col gap-1">
          <span class="pdf-control-muted">Projektname</span>
          <input
            v-model="name"
            type="text"
            maxlength="200"
            class="rounded-md border pdf-control-border px-2 py-1.5"
            data-testid="project-name"
          />
        </label>
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="submit"
            class="rounded-md border pdf-control-border pdf-control-surface px-3 py-1.5 pdf-control-hover disabled:opacity-50"
            :disabled="!canSave"
            data-testid="project-save"
          >
            {{
              projects.status === 'saving'
                ? 'Speichere…'
                : projects.current
                  ? 'Speichern (überschreiben)'
                  : 'Speichern'
            }}
          </button>
          <button
            v-if="projects.current"
            type="button"
            class="rounded-md border pdf-control-border px-3 py-1.5 pdf-control-hover disabled:opacity-50"
            :disabled="!canSave"
            data-testid="project-save-new"
            @click="save(true)"
          >
            Als neues Projekt
          </button>
          <span
            v-if="projects.current && projects.savedAt"
            class="text-xs pdf-control-muted"
            data-testid="project-saved-at"
          >
            Zuletzt gespeichert: {{ fmtDate(projects.savedAt) }}
          </span>
        </div>
      </form>

      <h3 class="mt-4 text-sm">Gespeicherte Projekte</h3>
      <p v-if="projects.status === 'listing'" class="mt-2 pdf-control-muted">Lade…</p>
      <p
        v-else-if="projects.projects.length === 0 && !projects.error"
        class="mt-2 pdf-control-muted"
        data-testid="projects-empty"
      >
        Noch keine Projekte gespeichert.
      </p>
      <ul class="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto" data-testid="projects-list">
        <li
          v-for="p in projects.projects"
          :key="p.id"
          class="rounded-md border pdf-control-border p-2"
          :class="{ 'pdf-control-raised': projects.current?.id === p.id }"
          data-testid="project-item"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="truncate" :title="p.name">
                {{ p.name }}
                <span v-if="projects.current?.id === p.id" class="text-xs pdf-control-muted"
                  >(geöffnet)</span
                >
              </div>
              <div class="text-xs pdf-control-muted tabular-nums">
                {{ fmtDate(p.updatedAt) }} · {{ p.pageCount }}
                {{ p.pageCount === 1 ? 'Seite' : 'Seiten' }} · {{ fmtSize(p.bytes) }}
              </div>
            </div>
            <div class="flex shrink-0 gap-1">
              <button
                type="button"
                class="rounded-md border pdf-control-border px-2 py-1 pdf-control-hover disabled:opacity-50"
                :disabled="projects.busy || doc.busy"
                data-testid="project-open"
                @click="open(p.id)"
              >
                {{ projects.status === 'loading' ? 'Öffne…' : 'Öffnen' }}
              </button>
              <button
                type="button"
                class="rounded-md border pdf-control-border px-2 py-1 pdf-control-hover disabled:opacity-50"
                :disabled="projects.busy"
                data-testid="project-delete"
                @click="confirmDelete = p.id"
              >
                Löschen
              </button>
            </div>
          </div>
          <div
            v-if="confirmOpen === p.id"
            class="mt-2 flex flex-wrap items-center gap-2 rounded-md pdf-control-warning-bg p-2 pdf-control-warning"
            data-testid="project-confirm-open"
          >
            <span>Nicht gespeicherte Änderungen am geöffneten Dokument gehen verloren.</span>
            <button
              type="button"
              class="rounded-md border pdf-control-border px-2 py-1"
              @click="open(p.id, true)"
            >
              Trotzdem öffnen
            </button>
            <button
              type="button"
              class="rounded-md border pdf-control-border px-2 py-1"
              @click="confirmOpen = null"
            >
              Abbrechen
            </button>
          </div>
          <div
            v-if="confirmDelete === p.id"
            class="mt-2 flex flex-wrap items-center gap-2 rounded-md pdf-control-error-bg p-2 pdf-control-error"
            data-testid="project-confirm-delete"
          >
            <span>„{{ p.name }}“ endgültig vom Server löschen?</span>
            <button
              type="button"
              class="rounded-md border pdf-control-border px-2 py-1"
              data-testid="project-delete-confirm"
              @click="remove(p.id)"
            >
              Löschen
            </button>
            <button
              type="button"
              class="rounded-md border pdf-control-border px-2 py-1"
              @click="confirmDelete = null"
            >
              Abbrechen
            </button>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>
