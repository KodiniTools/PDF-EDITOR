/**
 * Sprachfassungen der statischen index.html (öffentliche Variante).
 *
 * Crawler ohne JavaScript sehen nur das ausgelieferte HTML. Der Build schreibt deshalb
 * neben `index.html` (deutsch) eine `index.en.html` mit englischem Titel, englischer
 * Beschreibung, `<html lang="en">` und eigener Canonical-URL (`?lang=en`); nginx
 * liefert sie bei `?lang=en` aus (deploy/nginx-pdf-editor.conf). Beide Fassungen
 * verweisen per hreflang aufeinander.
 *
 * Reine Textfunktionen ohne DOM, damit vite.config.ts (Node) und Tests sie nutzen können.
 */

export interface LocalizedMeta {
  lang: 'de' | 'en'
  title: string
  description: string
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Ersetzt genau einen Treffer; fehlt er, ist index.html umgebaut worden und der Build bricht ab. */
function replaceOnce(html: string, pattern: RegExp, replacement: string, what: string): string {
  if (!pattern.test(html)) throw new Error(`index.html: ${what} nicht gefunden (localizedHtml).`)
  return html.replace(pattern, () => replacement)
}

/** hreflang-Verweise beider Sprachfassungen (in beiden Dateien identisch). */
export function alternateLinks(canonical: string): string {
  return [
    `<link rel="alternate" hreflang="de" href="${canonical}" />`,
    `<link rel="alternate" hreflang="en" href="${canonical}?lang=en" />`,
    `<link rel="alternate" hreflang="x-default" href="${canonical}" />`,
  ].join('\n    ')
}

/**
 * Setzt Sprache, Titel, Beschreibung, Canonical und hreflang in die fertige index.html.
 * `canonical` ist die deutsche Adresse (mit Slash am Ende); Englisch hängt `?lang=en` an.
 */
export function localizeHtml(html: string, meta: LocalizedMeta, canonical: string): string {
  const url = meta.lang === 'en' ? `${canonical}?lang=en` : canonical
  let out = html
  out = replaceOnce(out, /<html lang="[a-z-]*"/, `<html lang="${meta.lang}"`, '<html lang>')
  out = replaceOnce(
    out,
    /<title>[^<]*<\/title>/,
    `<title>${escapeHtml(meta.title)}</title>`,
    '<title>',
  )
  out = replaceOnce(
    out,
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    '<meta name="description">',
  )
  out = replaceOnce(
    out,
    /<link rel="canonical" href="[^"]*"\s*\/?>/,
    `<link rel="canonical" href="${url}" />\n    ${alternateLinks(canonical)}`,
    '<link rel="canonical">',
  )
  // Die App setzt `lang` am Container selbst; die Vorgabe soll zur Datei passen.
  out = replaceOnce(
    out,
    /<div id="app" lang="[a-z-]*">/,
    `<div id="app" lang="${meta.lang}">`,
    '#app',
  )
  return out
}
