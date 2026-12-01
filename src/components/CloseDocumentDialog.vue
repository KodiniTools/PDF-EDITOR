<script setup lang="ts">
/**
 * Rückfrage vor „Schließen“, wenn Änderungen noch nicht vollständig exportiert sind.
 * Schließen verwirft Dokument, Änderungen und Rückgängig-Verlauf endgültig.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

import { useI18n } from '@/i18n'

const emit = defineEmits<{ confirm: []; cancel: []; export: [] }>()
const { t } = useI18n()
const cancelButton = ref<HTMLButtonElement | null>(null)

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('cancel')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  // Sicherer Standard: Fokus auf „Abbrechen“, Enter verwirft also nichts.
  cancelButton.value?.focus()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center pdf-control-scrim p-4"
    @click.self="emit('cancel')"
  >
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="close-doc-title"
      aria-describedby="close-doc-text"
      class="w-full max-w-md rounded-xl pdf-control-dialog pdf-control-surface p-5 text-sm shadow-xl"
      data-testid="close-document-dialog"
    >
      <h2 id="close-doc-title" class="text-base">{{ t('closeDoc.title') }}</h2>
      <p id="close-doc-text" class="mt-1 pdf-control-muted">{{ t('closeDoc.text') }}</p>
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <button
          ref="cancelButton"
          type="button"
          class="rounded-md border pdf-control-border px-3 py-1.5 pdf-control-hover"
          data-testid="close-doc-cancel"
          @click="emit('cancel')"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          type="button"
          class="rounded-md border pdf-control-border px-3 py-1.5 pdf-control-hover"
          data-testid="close-doc-export"
          @click="emit('export')"
        >
          {{ t('closeDoc.export') }}
        </button>
        <button
          type="button"
          class="rounded-md pdf-control-primary px-3 py-1.5"
          data-testid="close-doc-confirm"
          @click="emit('confirm')"
        >
          {{ t('closeDoc.confirm') }}
        </button>
      </div>
    </div>
  </div>
</template>
