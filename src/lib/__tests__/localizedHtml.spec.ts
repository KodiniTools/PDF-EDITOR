import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { de } from '@/i18n/locales/de'
import { en } from '@/i18n/locales/en'
import { localizeHtml } from '@/lib/localizedHtml'

const CANONICAL = 'https://kodinitools.com/pdf-editor/'
const source = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8')

describe('localizeHtml', () => {
  const english = localizeHtml(
    source,
    { lang: 'en', title: en['meta.title'], description: en['meta.description'] },
    CANONICAL,
  )
  const german = localizeHtml(
    source,
    { lang: 'de', title: de['meta.title'], description: de['meta.description'] },
    CANONICAL,
  )

  it('schreibt die englische Fassung mit eigener Canonical-URL', () => {
    expect(english).toContain('<html lang="en">')
    expect(english).toContain(`<title>${en['meta.title']}</title>`)
    expect(english).toContain(`content="${en['meta.description']}"`)
    expect(english).toContain(`<link rel="canonical" href="${CANONICAL}?lang=en" />`)
    expect(english).toContain('<div id="app" lang="en">')
    expect(english).not.toContain(de['meta.title'])
  })

  it('lässt die deutsche Fassung deutsch', () => {
    expect(german).toContain('<html lang="de">')
    expect(german).toContain(`<title>${de['meta.title']}</title>`)
    expect(german).toContain(`<link rel="canonical" href="${CANONICAL}" />`)
  })

  it('verweist in beiden Fassungen per hreflang auf beide Sprachen', () => {
    for (const html of [german, english]) {
      expect(html).toContain(`<link rel="alternate" hreflang="de" href="${CANONICAL}" />`)
      expect(html).toContain(`<link rel="alternate" hreflang="en" href="${CANONICAL}?lang=en" />`)
      expect(html).toContain(`<link rel="alternate" hreflang="x-default" href="${CANONICAL}" />`)
    }
  })

  it('maskiert Sonderzeichen in Titel und Beschreibung', () => {
    const html = localizeHtml(
      source,
      { lang: 'en', title: 'A & B <x>', description: 'Say "hi"' },
      CANONICAL,
    )
    expect(html).toContain('<title>A &amp; B &lt;x&gt;</title>')
    expect(html).toContain('content="Say &quot;hi&quot;"')
  })

  it('bricht ab, wenn index.html umgebaut wurde', () => {
    expect(() =>
      localizeHtml(
        source.replace(/<link rel="canonical"[^>]*>/, ''),
        { lang: 'en', title: 't', description: 'd' },
        CANONICAL,
      ),
    ).toThrow(/canonical/)
  })
})
