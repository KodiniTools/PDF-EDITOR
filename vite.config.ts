import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import vueDevTools from 'vite-plugin-vue-devtools'

import { de } from './src/i18n/locales/de.ts'
import { en } from './src/i18n/locales/en.ts'
import { localizeHtml } from './src/lib/localizedHtml.ts'

/**
 * Zwei Varianten aus einem Quellbaum:
 * - Standard (`vite build`): öffentliche App unter /pdf-editor/, rein clientseitig.
 * - `--mode private`: private App unter /pdf-editor-privat/ mit echtem Schwärzen
 *   (MuPDF, AGPL) und KI-Vorschlägen über das Backend in server/.
 *
 * `__PRIVATE__` wird zur Build-Zeit ersetzt. Code hinter `if (__PRIVATE__)` bzw.
 * `__PRIVATE__ ? import(...) : null` fällt im öffentlichen Build komplett weg
 * (deploy/deploy.sh prüft, dass dist/ kein MuPDF enthält).
 */
const PRIVATE_MODE = 'private'
/** Port des Backends (nur für `pnpm dev:privat`), siehe server/README.md. */
const API_PORT = process.env.PDF_API_PORT ?? '3417'

/**
 * Wie Navigation und Footer in die Seite kommen:
 * - `ssi`: öffentlicher Build. index.html enthält nur die SSI-Anweisungen
 *   (`<!--#include virtual="/partials/….html" -->`), nginx setzt bei jedem Aufruf den
 *   aktuellen Stand ein (wie bei den anderen Kodini-Tools, `ssi on;` in
 *   deploy/nginx-pdf-editor.conf). Änderungen an Navigation, Footer oder Chat-Assistent
 *   wirken damit ohne neuen Build.
 * - `bundle`: Entwicklungsserver (kein SSI vorhanden) oder `KODINI_PARTIALS=bundle`:
 *   das Partial wird beim Bauen eingesetzt, seine Skripte laufen als gebündeltes Modul.
 * - `off`: private Variante, weder Navigation noch Footer.
 */
type PartialMode = 'ssi' | 'bundle' | 'off'

/**
 * Globale Navigation aus dem vorhandenen KodiniTools-Partial einbinden (siehe PartialMode).
 * Mit `off` (private Variante) entfällt die Navigation vollständig:
 * der Platzhalter wird aus index.html entfernt und das virtuelle Modul ist leer.
 * Mit `ssi` ist das Modul ebenfalls leer, die Skripte des Partials laufen dann inline.
 */
function globalNavigation(mode: PartialMode): Plugin {
  const deployedPartial = '/var/www/kodinitools.com/partials/nav.html'
  const partial =
    process.env.KODINI_NAV_PARTIAL ??
    (existsSync(deployedPartial)
      ? deployedPartial
      : fileURLToPath(new URL('./partials/nav.html', import.meta.url)))
  const script = /<script\s*>([\s\S]*?)<\/script>/gi
  const moduleId = '\0virtual:kodini-nav'

  return {
    name: 'kodini-global-navigation',
    transformIndexHtml(html) {
      if (mode === 'off') {
        return html.replace(/[ \t]*<div id="global-nav-slot"><!--INJECT:nav--><\/div>\r?\n?/, '')
      }
      if (mode === 'ssi') {
        return html.replace('<!--INJECT:nav-->', '<!--#include virtual="/partials/nav.html" -->')
      }
      const markup = readFileSync(partial, 'utf8').replace(script, '')
      return html.replace('<!--INJECT:nav-->', () => markup)
    },
    resolveId(id) {
      if (id === 'virtual:kodini-nav') return moduleId
    },
    load(id) {
      if (id !== moduleId) return
      if (mode !== 'bundle') return ''
      this.addWatchFile(partial)
      return Array.from(readFileSync(partial, 'utf8').matchAll(script), (match) => match[1]).join(
        '\n',
      )
    },
  }
}

/**
 * Globalen Footer aus dem KodiniTools-Partial einbinden (nur öffentliche Variante,
 * siehe PartialMode). Mit `ssi` liefert nginx den Footer samt Chat-Assistent aus.
 * Quelle für `bundle`: `KODINI_FOOTER_PARTIAL`, sonst das Server-Partial, sonst
 * `partials/footer.html`.
 *
 * Mit `bundle` laufen die Skripte des Partials wie bei der Navigation als gebündeltes
 * Modul und nicht inline. `document.write` funktioniert dort nicht (es würde die geladene
 * Seite ersetzen), deshalb wird die Jahreszahl über einen Platzhalter gesetzt.
 * Mit `off` (private Variante) entfällt der Footer vollständig.
 */
function globalFooter(mode: PartialMode): Plugin {
  const deployedPartial = '/var/www/kodinitools.com/partials/footer.html'
  const partial =
    process.env.KODINI_FOOTER_PARTIAL ??
    (existsSync(deployedPartial)
      ? deployedPartial
      : fileURLToPath(new URL('./partials/footer.html', import.meta.url)))
  const yearScript =
    /<script\s*>\s*document\.write\(\s*new Date\(\)\.getFullYear\(\)\s*\)\s*;?\s*<\/script>/gi
  const script = /<script\s*>([\s\S]*?)<\/script>/gi
  const moduleId = '\0virtual:kodini-footer'
  const fillYear =
    "document.querySelectorAll('[data-kodini-year]').forEach(function (el) {" +
    ' el.textContent = String(new Date().getFullYear()) })'

  return {
    name: 'kodini-global-footer',
    transformIndexHtml(html) {
      if (mode === 'off') {
        return html.replace(
          /[ \t]*<div id="global-footer-slot"><!--INJECT:footer--><\/div>\r?\n?/,
          '',
        )
      }
      if (mode === 'ssi') {
        return html.replace(
          '<!--INJECT:footer-->',
          '<!--#include virtual="/partials/footer.html" -->',
        )
      }
      const markup = readFileSync(partial, 'utf8')
        .replace(yearScript, '<span data-kodini-year></span>')
        .replace(script, '')
      return html.replace('<!--INJECT:footer-->', () => markup)
    },
    resolveId(id) {
      if (id === 'virtual:kodini-footer') return moduleId
    },
    load(id) {
      if (id !== moduleId) return
      if (mode !== 'bundle') return ''
      this.addWatchFile(partial)
      const scripts = Array.from(
        readFileSync(partial, 'utf8').replace(yearScript, '').matchAll(script),
        (match) => match[1] ?? '',
      ).filter((code) => {
        if (!code.includes('document.write')) return true
        this.warn('Footer-Partial: Skript mit document.write wurde ausgelassen.')
        return false
      })
      // Semikolon als Trenner: die Skripte sind IIFEs und würden sonst als Aufruf
      // des vorherigen Ausdrucks gelesen.
      return [fillYear, ...scripts].join(';\n')
    },
  }
}

/**
 * Öffentliche Variante: Favicon ausschließlich vom Server beziehen.
 * Die Datei liegt dort in /var/www/kodinitools.com/public/ und wird unter der
 * Hauptadresse ausgeliefert. Der Build enthält deshalb kein eigenes Favicon
 * (siehe `publicDir` unten). Abweichende Adresse: `KODINI_FAVICON_URL`.
 */
function serverFavicon(): Plugin {
  const url = process.env.KODINI_FAVICON_URL ?? 'https://kodinitools.com/favicon.ico'
  return {
    name: 'kodini-server-favicon',
    transformIndexHtml: {
      // Vor Vites eigener HTML-Verarbeitung, die "/favicon.ico" sonst auf die Base umschreibt.
      order: 'pre',
      handler(html) {
        const link = /<link rel="icon" href="[^"]*"\s*\/?>/
        if (!link.test(html)) {
          throw new Error('index.html: <link rel="icon"> nicht gefunden (serverFavicon).')
        }
        return html.replace(link, () => `<link rel="icon" href="${url}" />`)
      },
    },
  }
}

/**
 * Oberflächenschrift Supreme, nur der Regular-Schnitt (die Oberfläche ist nirgends fett).
 * Die Datei liegt auf dem Server unter /fonts/ (Site-Root,
 * wie bei den anderen Kodini-Tools) und sind nicht Teil des Repos. Das @font-face wird
 * nach Vites HTML-Verarbeitung eingefügt, damit "/fonts/…" nicht auf die Base
 * (/pdf-editor/…) umgeschrieben wird. Abweichender Ort: `KODINI_FONT_BASE`.
 * Fehlt eine Datei, greift die Systemschrift aus `--font-sans`.
 */
function serverFonts(): Plugin {
  // Liegt die Datei im Repo, wird sie gebündelt (src/lib/uiFonts.ts) – nichts einfügen.
  const local = existsSync(
    fileURLToPath(new URL('./src/assets/fonts/ui/Supreme-Regular.woff2', import.meta.url)),
  )
  if (local) return { name: 'kodini-server-fonts' }
  const base = (process.env.KODINI_FONT_BASE ?? '/fonts').replace(/\/+$/, '')
  const css =
    `@font-face{font-family:'Supreme';font-style:normal;font-weight:400;` +
    `font-display:swap;src:url('${base}/Supreme-Regular.woff2') format('woff2')}`
  return {
    name: 'kodini-server-fonts',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'link',
          attrs: {
            rel: 'preload',
            href: `${base}/Supreme-Regular.woff2`,
            as: 'font',
            type: 'font/woff2',
            crossorigin: '',
          },
          injectTo: 'head',
        },
        { tag: 'style', attrs: { 'data-kodini-fonts': '' }, children: css, injectTo: 'head' },
      ],
    },
  }
}

/**
 * Öffentliche Variante: Sprachfassungen der index.html für Crawler ohne JavaScript.
 * `index.html` bleibt deutsch und bekommt hreflang-Verweise; zusätzlich entsteht
 * `index.en.html` (englischer Titel, Beschreibung, `<html lang="en">`, Canonical
 * `?lang=en`), die nginx bei `?lang=en` ausliefert (deploy/nginx-pdf-editor.conf).
 * Texte kommen aus den Sprachdateien der App (`meta.title`, `meta.description`).
 */
function localizedIndexHtml(): Plugin {
  const canonical = 'https://kodinitools.com/pdf-editor/'
  return {
    name: 'kodini-localized-index-html',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const index = bundle['index.html']
      if (!index || index.type !== 'asset' || typeof index.source !== 'string') {
        this.error('kodini-localized-index-html: index.html fehlt im Bundle')
      }
      const html = index.source
      index.source = localizeHtml(
        html,
        { lang: 'de', title: de['meta.title'], description: de['meta.description'] },
        canonical,
      )
      this.emitFile({
        type: 'asset',
        fileName: 'index.en.html',
        source: localizeHtml(
          html,
          { lang: 'en', title: en['meta.title'], description: en['meta.description'] },
          canonical,
        ),
      })
    },
  }
}

/** Private Seite: nicht indexieren, keine Canonical-URL der öffentlichen App. */
function privateHtml(): Plugin {
  return {
    name: 'kodini-private-html',
    transformIndexHtml(html) {
      return html
        .replace(/<title>[^<]*<\/title>/, '<title>Kodini PDF-Editor (privat)</title>')
        .replace(/\s*<meta\s+name="description"[\s\S]*?\/>/, '')
        .replace(
          /<link rel="canonical"[^>]*>/,
          '<meta name="robots" content="noindex, nofollow" />',
        )
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  const isPrivate = mode === PRIVATE_MODE
  const partials: PartialMode = isPrivate
    ? 'off'
    : command === 'build' && process.env.KODINI_PARTIALS !== 'bundle'
      ? 'ssi'
      : 'bundle'
  // Muss zu BASE_PATH in deploy/deploy.sh bzw. deploy/deploy-privat.sh passen.
  const base = isPrivate ? '/pdf-editor-privat/' : '/pdf-editor/'

  return {
    base,
    define: {
      __PRIVATE__: JSON.stringify(isPrivate),
    },
    plugins: [
      vue(),
      tailwindcss(),
      vueDevTools(),
      globalNavigation(partials),
      globalFooter(partials),
      serverFonts(),
      ...(isPrivate ? [privateHtml()] : [serverFavicon(), localizedIndexHtml()]),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: isPrivate
      ? {
          proxy: {
            [`${base}api/`]: {
              target: `http://127.0.0.1:${API_PORT}`,
              rewrite: (path) => path.slice(base.length - 1),
            },
          },
        }
      : undefined,
    // public/ enthält nur das Favicon der privaten Variante. Die öffentliche Variante
    // bezieht ihres vom Server (serverFavicon) und kopiert deshalb nichts aus public/.
    publicDir: isPrivate ? 'public' : false,
    build: {
      outDir: isPrivate ? 'dist-privat' : 'dist',
      // pdf.js + pdf-lib landen im lazy geladenen Editor-Chunk (~860 kB, ~310 kB gzip).
      chunkSizeWarningLimit: 1000,
    },
  }
})
