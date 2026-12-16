import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h } from 'vue'

import { routes } from '@/router'
import LandingView from '@/views/LandingView.vue'

/** Router mit den echten (öffentlichen) Routen; der Editor wird nicht geladen. */
function makeRouter() {
  const EditorStub = defineComponent({ name: 'EditorStub', render: () => h('div', 'editor') })
  return createRouter({
    history: createMemoryHistory(),
    routes: routes.map((r) =>
      r.name === 'editor' ? { path: r.path, name: r.name, component: EditorStub } : r,
    ),
  })
}

afterEach(() => document.documentElement.classList.remove('pdf-landing-active'))

describe('Routen (öffentlich)', () => {
  it('zeigt unter / die Startseite und unter /app den Editor', async () => {
    const router = makeRouter()
    await router.push('/')
    expect(router.currentRoute.value.name).toBe('landing')
    await router.push('/app')
    expect(router.currentRoute.value.name).toBe('editor')
  })

  it('leitet unbekannte Pfade auf die Startseite', async () => {
    const router = makeRouter()
    await router.push('/gibt-es-nicht')
    expect(router.currentRoute.value.name).toBe('landing')
  })
})

describe('LandingView', () => {
  it('verlinkt Startseite und Editor', async () => {
    const router = makeRouter()
    await router.push('/')
    const wrapper = mount(LandingView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.get('h1').text()).toBe('PDF-Editor')
    expect(wrapper.get('.landing-title-pdf').text()).toBe('PDF-')
    expect(wrapper.get('.landing-tab[aria-current="page"]').text()).toBe('Startseite')
    expect(wrapper.get('[data-testid="landing-cta"]').attributes('href')).toBe('/app')
    expect(wrapper.get('[data-testid="landing-tab-editor"]').attributes('href')).toBe('/app')
    expect(wrapper.findAll('.landing-features .landing-card')).toHaveLength(3)
    expect(wrapper.get('[data-testid="landing-cta-final"]').attributes('href')).toBe('/app')
    wrapper.unmount()
  })

  it('zeigt Vorteile, drei Schritte, FAQ und passende Tools', async () => {
    const router = makeRouter()
    await router.push('/')
    const wrapper = mount(LandingView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.findAll('[data-testid="landing-benefit"]')).toHaveLength(3)
    expect(wrapper.findAll('.landing-steps > li')).toHaveLength(3)
    expect(wrapper.findAll('.landing-faq-item')).toHaveLength(5)
    expect(
      wrapper.findAll('[data-testid="landing-related-link"]').map((a) => a.attributes('href')),
    ).toEqual([
      'https://kodinitools.com/texteditor/',
      'https://kodinitools.com/bilderseriebearbeiten/',
      'https://kodinitools.com/bildkonverter/',
    ])
    const headings = wrapper.findAll('h2').map((h) => h.text())
    expect(headings).toEqual([
      'Funktionen',
      'Weitere Vorteile im Überblick',
      'In drei Schritten zum fertigen PDF',
      'Häufig gestellte Fragen (FAQ)',
      'Passende KodiniTools für deinen Workflow',
      'Bereit zum Loslegen?',
    ])
    wrapper.unmount()
  })

  it('lässt die Seite nur solange als Ganzes scrollen, wie sie angezeigt wird', async () => {
    const router = makeRouter()
    await router.push('/')
    const wrapper = mount(LandingView, { global: { plugins: [router] } })
    expect(document.documentElement.classList.contains('pdf-landing-active')).toBe(true)
    wrapper.unmount()
    expect(document.documentElement.classList.contains('pdf-landing-active')).toBe(false)
  })
})
