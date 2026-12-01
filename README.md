# PDF-Editor (Vue 3)

Rein clientseitiger PDF-Editor: Dateien verlassen den Browser nicht.

## Funktionen

- PDFs öffnen (Button oder Drag & Drop), mehrere Dateien = **zusammenführen**
- **Scan / Foto** übernehmen: JPEG, PNG, WebP oder GIF wird als A4-Seite (hoch/quer nach Bild) eingefügt, bis 3600 px Kantenlänge (≈ 300 dpi); auf Handy/Tablet öffnet der Button die Kamera. Direkter Zugriff auf einen Scanner ist im Browser nicht möglich (kein TWAIN/WIA/eSCL) – Scanner-App speichern lassen und die Datei öffnen
- Seiten anzeigen (pdf.js), Miniaturen lazy gerendert
- Seiten **drehen**, **löschen**, **umsortieren** (Drag & Drop oder ↑/↓)
- **Vorhandenen Text bearbeiten**: Textzeile anklicken → wird abgedeckt und als editierbarer Text (gleiche Position/Größe, passende Standardschrift) neu gesetzt
- **Kopieren und Einfügen**: ausgewähltes Element (Text, Bild, Signatur, Markierung, Abdeckung) oder erkannte Textzeilen kopieren (`Strg+C` bzw. „Kopieren“) und auf einer beliebigen Seite einfügen (`Strg+V` bzw. „Einfügen“). Zeilen markiert man im Werkzeug „Text bearbeiten“ mit „Zeilen markieren“ oder `Umschalt`+Klick; das Original bleibt unverändert. Eingefügt wird an gleicher Stelle wie auf der Herkunftsseite, dort selbst 10 pt versetzt. Kopierte Zeilen werden wie bei „Text bearbeiten“ mit Helvetica/Times/Courier neu gesetzt
- **Abdecken** (Weiß/Schwarz/Farbe) – nur optisch, der Inhalt darunter bleibt in der PDF auslesbar (echtes Schwärzen: siehe private Variante)
- Annotationen: **Text** (mehrzeilig, Größe/Farbe), **Markierung** (Rechteck, Farbe), **Signatur** (zeichnen oder PNG/JPEG hochladen), **Bild** (PNG, JPEG, WebP, GIF; Button „Bild“, wird zentriert eingefügt, große Fotos auf 2400 px verkleinert)
- Annotationen verschieben, Markierung/Bild/Signatur skalieren; löschen per ✕ an der Auswahl, Button „Löschen“ in der Toolbar oder Entf
- **Rückgängig/Wiederholen** mit 50 Schritten (Strg+Z, Strg+Y bzw. Strg+Umschalt+Z, Buttons ↶/↷); Ziehen und Tippen zählen je als ein Schritt
- **Export** als neue PDF (pdf-lib); Drehung und Annotationen werden eingebrannt. Ein Dialog fragt: alle Seiten, nur markierte (Häkchen an der Seitenkachel) oder nur die aktuelle Seite
- **Drucken** (Button oder Strg+P) mit derselben Seitenauswahl: die exportierte PDF wird mit pdf.js in Bilder (≈ 180 dpi) gerendert und über den Druckdialog des Browsers ausgegeben (kein iframe, keine CSP-Ausnahme nötig)

Tastatur: Alle Funktionen haben Kürzel; `?` oder `F1` (bzw. die Taste ⌨ in der Werkzeugleiste) zeigt die vollständige Übersicht. Auswahl:

- Datei: `Strg+O`/`O` öffnen, `F` Scan/Foto, `Strg+S` exportieren, `Strg+P`/`P` drucken
- Werkzeuge: `V` Verschieben, `E` Text bearbeiten, `T` Text, `H` Markieren, `A` Abdecken, `S` Signatur (`Umschalt+S` neu), `B` Bild
- Element: Pfeile verschieben (mit `Umschalt` 10 pt), `Strg+D` duplizieren, `Strg+C`/`Strg+V` kopieren und auf der aktuellen Seite einfügen, `Entf` löschen, `Esc` Auswahl aufheben
- Seiten: `↑/↓`, `Bild↑/↓`, `Pos1/Ende` wechseln, `Alt+↑/↓` verschieben, `Umschalt+L/R` drehen, `Umschalt+Entf` löschen, `M` markieren, `Strg+A` / `Strg+Umschalt+A` alle/keine
- Ansicht: `Strg+Z`/`Strg+Y` Rückgängig/Wiederholen, `+`/`−`/`0` Zoom
- Export-/Druckdialog: `1`/`2`/`3` alle/markierte/aktuelle Seite, `Enter` starten, `Esc` schließen
- Nur privat: `R` Schwärzen, `N` Neues Dokument, `K` Kosten, `1`–`4` Reiter rechts, `Strg+Enter` / `Strg+Umschalt+Enter` / `Strg+Alt+Enter` Aktionen des Reiters, KI-Leiste am Textfeld `Alt+1`–`Alt+5`, `Alt+Enter` übernehmen, `Alt+⌫` verwerfen

Auf dem Mac gilt `⌘` statt `Strg`. In Eingabefeldern wirken nur `Strg`-Kürzel, die das Feld nicht selbst nutzt.

## Stack

Vue 3 (`<script setup>`, TS strict), Vite, Pinia, Vue Router, Tailwind CSS v4, Vitest + Vue Test Utils, ESLint + oxlint + Prettier, pdf.js (`pdfjs-dist`), pdf-lib.

## Start

```bash
pnpm install
pnpm dev          # http://localhost:5173/pdf-editor/
pnpm test         # Vitest einmalig; Watch-Modus: pnpm test:unit
pnpm lint
pnpm build        # Type-Check + Produktions-Build nach dist/
```

Node `^22.18` oder `>=24.12`.

## Deployment (kodinitools.com/pdf-editor)

Die App wird mit `base: '/pdf-editor/'` gebaut und als statische Dateien von nginx ausgeliefert (kein Node-Prozess auf dem Server).

Einmalig auf dem VPS:

```bash
git clone https://github.com/KodiniTools/PDF-EDITOR.git /opt/kodini-build/pdf-editor
chmod +x /opt/kodini-build/pdf-editor/deploy/deploy.sh
# Block aus deploy/nginx-pdf-editor.conf in den server{}-Block von
# /etc/nginx/sites-enabled/kodinitools.com einfügen, dann:
sudo nginx -t && sudo systemctl reload nginx
```

Jedes Update:

```bash
/opt/kodini-build/pdf-editor/deploy/deploy.sh -n   # Probelauf
/opt/kodini-build/pdf-editor/deploy/deploy.sh      # bauen, testen, atomar nach /var/www/kodinitools.com/pdf-editor/
```

Das Script prüft Node-Version, Asset-Präfix und dass der pdf.js-Worker (`.mjs`) als JavaScript ausgeliefert wird.

Navigation, Footer und Chat-Assistent kommen in der öffentlichen Variante per SSI aus `/partials/` (wie bei den anderen Kodini-Tools): `dist/index.html` enthält nur `<!--#include virtual="/partials/nav.html" -->` bzw. `footer.html`, nginx setzt bei jedem Aufruf den aktuellen Stand ein. Dafür braucht der nginx-Block `ssi on;` (siehe `deploy/nginx-pdf-editor.conf`); `deploy.sh` meldet einen Fehler, wenn die Anweisungen unersetzt ausgeliefert werden. Änderungen an Navigation, Footer oder Assistent brauchen damit keinen neuen Build. Der Entwicklungsserver (`pnpm dev`) setzt die Partials weiterhin selbst ein (`partials/` im Repo), ebenso ein Build mit `KODINI_PARTIALS=bundle` (z. B. für `pnpm preview`). Die private Variante hat weder Navigation noch Footer.

### Englische Fassung (`?lang=en`)

Der öffentliche Build schreibt neben `index.html` (deutsch) eine `index.en.html` mit englischem Titel, englischer Beschreibung, `<html lang="en">` und Canonical `…/pdf-editor/?lang=en`; beide verweisen per hreflang aufeinander (`localizedIndexHtml` in `vite.config.ts`, Texte aus `meta.title`/`meta.description` der Sprachdateien). nginx liefert sie bei `?lang=en` aus (`map $arg_lang $pdf_editor_index` und `index`/`try_files` in `deploy/nginx-pdf-editor.conf`). Die App wertet `?lang=en|de` beim Start aus und speichert die Sprache in `localStorage.locale`, damit Navigation und Footer mitziehen. Die private Variante bleibt deutsch und bekommt keine `index.en.html`.

## Private Variante (kodinitools.com/pdf-editor-privat)

Gleicher Quellcode, eigener Build-Modus `private`. Nur für die Eigennutzung, hinter Basic Auth, nicht indexiert.

Zusätzlich zur öffentlichen App:

- **Echtes Schwärzen** (Werkzeug „Schwärzen“, Taste `R`): beim Export entfernt [MuPDF.js](https://mupdf.readthedocs.io/) Text, Vektorgrafik und Bildpixel unter den Flächen, löscht Kommentare, Links und Formularfelder (inkl. Feldwert) im Bereich, entfernt Metadaten (Info, XMP, PieceInfo, Vorschaubilder) und schreibt die Datei komplett neu. Danach wird geprüft, dass in den Flächen kein Text mehr extrahierbar ist, sonst bricht der Export ab. Farbe wählbar (Schwarz, Weiß, Grau oder beliebig; auch nachträglich für eine ausgewählte Schwärzung). Im Editor sind Schwärzungen halbtransparent mit rotem Rand, im Export deckend in ihrer Farbe.
- **„Text bearbeiten“ entfernt die alte Zeile echt**: die weiße Abdeckung einer ersetzten Zeile ist im privaten Build eine echte (weiße) Schwärzung – der alte Text steht nicht mehr unsichtbar im Export. Im öffentlichen Build bleibt es eine optische Abdeckung.
- **KI-Schwärzungsvorschläge** (Seitenleiste, Reiter „Schwärzen“): der Seitentext (pdf.js) geht über das eigene Backend an Claude; gefundene Stellen (Namen, Adressen, IBAN, Telefon, E-Mail, Geburtsdaten, IDs …) werden auf der Seite markiert, per Klick an-/abgewählt und mit „n schwärzen“ als echte Schwärzungen übernommen (ein Undo-Schritt).
- **Fragen zum Dokument** (Seitenleiste, Reiter „Fragen“): Chat über den Text aller Seiten, z. B. „Zusammenfassen“, „Fristen & Termine“, „Beträge“, „Kündigung“ oder eigene Fragen. Antworten nennen Seiten als „(S. 3)“; die Zahl springt zur Seite. Folgefragen beziehen sich auf den bisherigen Verlauf (der Dokumenttext wird im Backend per Prompt-Cache wiederverwendet). Seiten ohne Text (Scans) werden nicht berücksichtigt und angezeigt.
- **Gescannte Seiten** (ohne Textebene): werden für Schwärzungsvorschläge und Fragen per Bilderkennung (Claude Vision) gelesen. Das Seitenbild (JPEG, längste Seite 1568 px) geht einmal ans Backend, das Ergebnis wird pro Seite zwischengespeichert. Die Flächen sind dort ungenauer als bei echtem Text und werden großzügig bemessen; abschaltbar im Reiter „Schwärzen“. MuPDF schwärzt beim Export die Bildpixel.
- **Formulare ausfüllen** (Seitenleiste, Reiter „Formular“): erkennt Textfelder, Checkboxen, Radio-Gruppen und Auswahllisten samt Beschriftung auf der Seite. Werte lassen sich direkt eintragen oder mit „KI ausfüllen“ aus den **Stammdaten** vorschlagen (freier Text, nur im Browser gespeichert). Vorschläge werden einzeln oder gesammelt übernommen; auf der Seite erscheint eine Vorschau. Beim Export trägt MuPDF die Werte ein und übernimmt alle Felder fest in die Seiten (der Export enthält ohnehin kein ausfüllbares Formular mehr). Felder in geschwärzten Bereichen werden vorher entfernt. Nicht unterstützt: Listenfelder mit Mehrfachauswahl, Unterschriftsfelder, schreibgeschützte Felder.
- **Umschreiben & Übersetzen**: unter einem ausgewählten Textfeld (eigener Text oder per „Text bearbeiten“ ersetzte Zeile) erscheint eine KI-Leiste: Korrigieren, Kürzer, Förmlicher, Einfacher, Übersetzen (Deutsch, Englisch, Kroatisch, Bosnisch, Italienisch, Spanisch, Französisch, Niederländisch, Portugiesisch; die letzte Zielsprache wird gemerkt). Das Ergebnis erscheint als Vorschau und wird per „Übernehmen“ eingesetzt (ein Undo-Schritt). Ersetzte PDF-Zeilen bleiben einzeilig. Textfelder mit Zeichen außerhalb der PDF-Standardschriften (z. B. č, ć, đ) erhalten im Export eine eingebettete Unicode-Schrift (DejaVu-Teilmenge in `src/lib/fonts/`, Lizenz dort; gilt auch für die öffentliche Variante); Zeichen, die auch diese nicht kennt (z. B. Emojis), werden vorab angezeigt.

- **Bilder** (Reiter „Bilder“): eingebettete Bilder der aktuellen Seite werden ohne KI gefunden (MuPDF, exakte Position); „Mit KI suchen“ lässt Claude Fotos, Logos, Stempel, Unterschriften und Grafiken auch in Scans markieren (`POST /api/detect-images`, Positionen sind Schätzungen). Jedes Bild lässt sich löschen (weiße, echte Schwärzung: beim Export entfernt MuPDF die Bildpixel) oder durch eine hochgeladene Datei ersetzen (eingepasst, ein Undo-Schritt). Claude selbst bearbeitet keine Pixel und erzeugt keine Bilder.
- **Kosten** (Button „Kosten“ in der Toolbar): Der Server zählt die Tokens jeder KI-Anfrage dieser App, rechnet sie nach Listenpreis in USD um und speichert Summen je Tag und Modell dauerhaft (`/var/lib/pdf-editor-privat-api/usage.json`, systemd `StateDirectory`). Der Dialog zeigt dieser Monat, heute und je Modell, klar als Schätzung gekennzeichnet (nur Anfragen dieses Editors). Mit einem funktionierenden Admin-Key (`ANTHROPIC_ADMIN_KEY`) zeigt er stattdessen die echten Kosten der ganzen Organisation (Usage & Cost Analytics, 4–24 h verzögert); lehnt Anthropic den Key ab (401/403), gilt automatisch die eigene Zählung (neuer Versuch nach 1 h). Dazu ein optionales Monatsbudget und ein Konto: eingetragene Zahlungen/Aufladungen minus Kosten ab Kontobeginn ergibt „Offener Betrag“ bzw. „Guthaben (geschätzt)“; diese Einträge liegen nur im Browser.
- **Neues Dokument**: Format A4, A5, A3, US Letter oder US Legal, Hoch- oder Querformat. Ohne Beschreibung entstehen leere Seiten (lokal, keine KI-Anfrage). Mit Beschreibung (z. B. „Rechnungsvorlage mit Positionstabelle“) liefert Claude Überschriften, Absätze, Listen, Tabellen und Ausfüllfelder, die der Browser mit pdf-lib im gewählten Format setzt; das PDF wird geöffnet bzw. an das offene Dokument angehängt.
- **Modellauswahl** (Toolbar „KI-Modell“, gilt für alle KI-Funktionen, im Browser gespeichert): Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 (Allowlist auf dem Server: `ANTHROPIC_MODELS`). Jede Anfrage läuft und wird abgerechnet **nur** über das gewählte Modell: kein serverseitiger Fallback auf ein anderes Modell; lehnt das Modell ab, erscheint eine Fehlermeldung. Neben der Auswahl stehen das tatsächlich verwendete Modell (`message.model` der API), die Tokens und eine Kostenschätzung nach Listenpreis.

MuPDF steht unter AGPL und landet **nur** im privaten Build: privater Code liegt in `src/private/` und wird nur hinter `__PRIVATE__` (Build-Konstante) dynamisch importiert. `deploy/deploy.sh` bricht ab, falls `dist/` doch MuPDF enthält.

```bash
pnpm dev:privat        # http://localhost:5173/pdf-editor-privat/ (API-Proxy auf 127.0.0.1:3417)
pnpm build:privat      # -> dist-privat/
cd server && pnpm install && ANTHROPIC_API_KEY=… pnpm dev   # Backend lokal (oder server/.env)
cd server && pnpm test && pnpm type-check
```

### Backend (`server/`)

Kleiner Node-Server ohne Framework (`node:http`, TypeScript direkt per Node-Type-Stripping, Node `^22.18` / `>=24.12`), einzige Abhängigkeit `@anthropic-ai/sdk`. Lauscht nur auf `127.0.0.1`; nginx übernimmt TLS und Zugriffsschutz.

- `GET /api/health` → `{ ok, model, models, costs, costSource }` (Standardmodell, wählbare Modelle, Kostenrechner, Quelle `anthropic` oder `local`)
- `GET /api/costs?from=JJJJ-MM-TT[&refresh=1]` → `{ currency: 'USD', source: 'anthropic' | 'local', notice, from, to, refreshedAt, fetchedAt, days: [{ date, total, models: { [modell]: usd } }] }` (UTC-Tage; ab 2026-01-01, höchstens 364 Tage zurück; Anthropic-Kosten 10 min gecacht, `refresh` frühestens nach 1 min)
- Jeder `POST` akzeptiert optional `model` (muss in `models` stehen, sonst 400); jede Antwort enthält `meta: { model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }` mit dem tatsächlich verwendeten Modell
- `POST /api/generate-document` mit `{ prompt, format: 'A4' | 'A5' | 'A3' | 'Letter' | 'Legal', orientation: 'portrait' | 'landscape', language? }` → `{ document: { title, blocks: [{ type: 'heading' | 'paragraph' | 'bullets' | 'numbered' | 'table' | 'field' | 'divider' | 'spacer' | 'pagebreak', … }] } }`
- `POST /api/redaction-suggestions` mit `{ pages: [{ page, lines: [...] }] }` → `{ findings: [{ page, text, category, reason }] }`
- `POST /api/form-suggestions` mit `{ fields: [{ id, type: 'text' | 'checkbox' | 'radio' | 'choice', label, context, page, options?, multiline?, maxLength? }], profile, pages? }` → `{ suggestions: [{ id, value, reason }] }`
- `POST /api/ocr` mit `{ image: <base64>, mediaType: 'image/jpeg' | 'image/png', width, height }` → `{ lines: [{ text, box: [x0, y0, x1, y1] }] }` (Bildpixel)
- `POST /api/detect-images` mit `{ image: <base64>, mediaType, width, height }` → `{ regions: [{ kind: 'photo' | 'logo' | 'signature' | 'stamp' | 'graphic' | 'other', label, box: [x0, y0, x1, y1] }] }` (Bildpixel)
- `POST /api/rewrite` mit `{ text, mode: 'correct' | 'shorter' | 'formal' | 'simple' | 'translate', language?, singleLine? }` → `{ text }`
- `POST /api/ask` mit `{ pages, messages: [{ role: 'user' | 'assistant', content }] }` (abwechselnd, letzte = Frage, höchstens 40) → `{ answer }`

Kostenrechner: ohne Einstellung zählt der Server selbst (Datei: `USAGE_FILE`, sonst `$STATE_DIRECTORY/usage.json`, lokal `server/data/usage.json`; kein Dokumentinhalt). Optional `ANTHROPIC_ADMIN_KEY` (Admin-Key aus der Console, `sk-ant-admin…`; normale API-Keys bekommen 403) für die echten Kosten der Organisation. Er darf die Organisation verwalten, bleibt nur auf dem Server und wird ausschließlich für `GET /v1/organizations/analytics/cost` benutzt. Preise der eigenen Zählung: `server/src/pricing.ts` (muss zu `src/private/models.ts` passen).

Der API-Key steht nur in `/etc/kodini/pdf-editor-privat-api.env` (Vorlage: `deploy/pdf-editor-privat-api.env.example`) und verlässt den Server nie. Standardmodell: `claude-opus-5-5` (`ANTHROPIC_MODEL`), wählbar laut `ANTHROPIC_MODELS`; strukturierte JSON-Ausgabe, kein Fallback auf andere Modelle (Abrechnung nur über das gewählte Modell). Das Log enthält pro Anfrage Modell und Tokens (`model=… in=… out=…`), aber keinen Inhalt. Das Backend verwirft Treffer, die nicht wörtlich im Seitentext stehen, und loggt keinen Dokumentinhalt. Größenlimits: 1 MB Body, 60 000 Zeichen pro Schwärzungsanfrage (das Frontend teilt längere Dokumente auf), 400 000 Zeichen Dokumenttext pro Frage (`MAX_ASK_CHARS`; das Frontend schickt höchstens 300 000 und kürzt den Verlauf, damit die Anfrage unter 1 MB bleibt), höchstens 2 KI-Anfragen gleichzeitig.

### Einrichtung auf dem VPS (einmalig)

```bash
# 1. Freien Port prüfen (Standard 3417). Keine Ausgabe = frei.
sudo ss -tlnp | grep -w 3417

# 2. Eigener Checkout für die private Variante
git clone https://github.com/KodiniTools/PDF-EDITOR.git /opt/kodini-build/pdf-editor-privat
chmod +x /opt/kodini-build/pdf-editor-privat/deploy/deploy-privat.sh

# 3. Konfiguration mit API-Key (Port ggf. anpassen)
sudo install -d -m 755 /etc/kodini
sudo install -m 600 -o root -g root /opt/kodini-build/pdf-editor-privat/deploy/pdf-editor-privat-api.env.example /etc/kodini/pdf-editor-privat-api.env
sudo nano /etc/kodini/pdf-editor-privat-api.env

# 4. Zugangsdaten für Basic Auth (apache2-utils)
sudo htpasswd -c -B /etc/nginx/.htpasswd-pdf-editor-privat kodini

# 5. Block aus deploy/nginx-pdf-editor-privat.conf in den server{}-Block von
#    /etc/nginx/sites-enabled/kodinitools.com einfügen (Port in proxy_pass = PORT aus Schritt 3)
sudo nginx -t && sudo systemctl reload nginx

# 6. Deployen (installiert auch den systemd-Service pdf-editor-privat-api)
/opt/kodini-build/pdf-editor-privat/deploy/deploy-privat.sh -n   # Probelauf
/opt/kodini-build/pdf-editor-privat/deploy/deploy-privat.sh
```

Ist 3417 belegt: anderen Port wählen (z. B. `sudo ss -tlnp | grep -w 3427`), in der env-Datei `PORT=` und im nginx-Block `proxy_pass` ändern. `deploy-privat.sh` warnt, wenn beide nicht zusammenpassen.

Das Skript prüft Node-Version, env-Datei, API-Key, Port, htpasswd, baut und testet Frontend und Backend, installiert das Backend nach `/opt/kodini-apps/pdf-editor-privat-api/` (mit Rollback, falls `/api/health` nicht antwortet), schwenkt das Frontend atomar nach `/var/www/kodinitools.com/pdf-editor-privat/` und prüft zum Schluss, dass die Seite ohne Login **401** liefert. Mit `CHECK_AUTH=kodini:passwort` prüft es zusätzlich API und WASM-MIME-Typ über nginx.

Betrieb: `systemctl status pdf-editor-privat-api`, Logs: `journalctl -u pdf-editor-privat-api -f`. Der Dienst läuft mit `DynamicUser` und Härtung; Node muss systemweit installiert sein (nicht unter `/root` oder `/home`, z. B. nvm).

Grenzen: Gescannte Seiten ohne Textebene bekommen keine KI-Vorschläge (manuell schwärzen). Die Position innerhalb eines Textelements wird über Zeichenbreiten geschätzt; die Flächen sind leicht großzügig und können ein angrenzendes Satzzeichen mit entfernen. Ein Formularfeld mit mehreren Widgets verliert beim Schwärzen eines Widgets seinen Wert insgesamt.

## Architektur

```
src/
  types/pdf.ts             Datenmodell (PageRef, Annotation, Tool)
  lib/geometry.ts          Koordinaten: Anzeige (gedreht, oben links) → PDF (unten links)
  services/pdfRenderer.ts  pdf.js: Öffnen + Rendern (einzige Stelle mit pdf.js)
  services/pdfExport.ts    pdf-lib: Validierung + Export (rein, in Node testbar)
  stores/document.ts       Pinia: Quellen, Seitenliste, Annotationen, Werkzeug, Zoom, Verlauf
  lib/undoHistory.ts       Snapshot-Verlauf (Undo/Redo, Bündelung, Limit)
  components/              Toolbar, Sidebar/Miniaturen, PageEditor (Overlay), SignatureDialog
  views/EditorView.vue     Layout, Datei-Drop, Tastaturkürzel, Download
  private/                 nur privater Build: MuPDF-Schwärzung, KI-Vorschläge (Store, Panel, Overlay)
server/                    Backend der privaten Variante (Proxy zur Anthropic API)
deploy/                    nginx-Blöcke, deploy.sh (öffentlich), deploy-privat.sh + systemd-Unit (privat)
```

- Die Seitenliste ist die Single Source of Truth: jede Seite verweist auf `sourceId + sourceIndex`; Löschen/Sortieren ändert nur die Liste, die Originalbytes bleiben unverändert.
- Annotationen werden in PDF-Punkten im _angezeigten_ (gedrehten) Raum gespeichert; beim Drehen werden sie mitgeführt, beim Export über `displayToPdf` umgerechnet.
- Rohbytes und pdf.js-Dokumente liegen außerhalb des reaktiven States (Performance).

## Grenzen / Follow-ups

- Verschlüsselte oder passwortgeschützte PDFs werden abgelehnt.
- Export-Text nutzt Helvetica/Times/Courier (WinAnsi); Zeichen außerhalb davon (z. B. č, ć, đ, ł) bekommen eine eingebettete DejaVu-Teilmenge (Latein inkl. Latin Extended-A). Was auch diese nicht kennt (z. B. Emoji, Kyrillisch), wird zu `?`.
- „Text bearbeiten“ ersetzt Zeilen optisch (Abdeckung + neuer Text) mit Helvetica/Times/Courier; die Originalschrift und Fett/Kursiv werden nicht übernommen, der Originaltext bleibt unter der Abdeckung erhalten. Gescannte PDFs (ohne Textebene) und gedreht laufender Text sind nicht bearbeitbar.
- Keine Formularfelder. Der Undo-Verlauf lebt nur im Browser-Tab (geht beim Neuladen verloren).
- Formulare/Links der Quelle bleiben beim Kopieren der Seiten erhalten, Lesezeichen (Outline) nicht.
