# AI Chat Exporter — PDF & Word

A Chrome extension (Manifest V3) that exports any response from **ChatGPT**, **Gemini**, or **Claude** as a clean, downloadable **PDF** or **Word (.docx)** file — with real selectable text, proper headings, code blocks, tables, lists, and true 2D math rendering (stacked fractions, radicals, boxed equations).

**Current version:** 3.4.0

---

## ✨ Features

- **One-click export** of the latest AI response, or point-and-click any message on the page.
- **Multi-select** — pick several responses in one pass; they're merged into a single PDF/Word document in conversation order, separated by rules.
- **PDF output** rendered natively with jsPDF's text API — real selectable text, never a blank screenshot, correct on light *and* dark site themes.
- **Word output** generated as native OOXML — display equations become **real Word equations (OMML)**: stacked fractions, radicals, super/subscripts, and boxed frames, fully editable in Word's own equation editor.
- **True 2D math in PDF** — a built-in layout engine renders LaTeX with stacked fractions, scaled radicals with vinculum bars, raised superscripts, italic variables, and `\boxed{}` frames, visually matching KaTeX.
- **Full content model** — headings, bold/italic/inline-code runs, fenced code blocks, ordered/unordered lists (nested), tables with borders, block quotes, and horizontal rules all survive the export.
- **Unicode-safe** — embedded subsetted DejaVu fonts cover Greek letters, `π √ ≥ ≈ →`, superscripts like `r³` and `10⁶`, and box-drawing characters in ASCII diagrams.
- **Bangla (বাংলা) support** — Bengali text exports correctly in both formats. PDF renders Bengali via the browser's own text shaper (correct conjuncts like ক্ষ and matras like কি) as crisp inline images, mixed seamlessly with selectable Latin text; Word uses Nirmala UI as the complex-script font, so Bangla stays real editable text.
- **100% local** — no server, no analytics, no data leaves your machine. All libraries are bundled (MV3-compliant, no remote code).

## 🌐 Supported sites

| Site | URL |
|---|---|
| ChatGPT | `chatgpt.com`, `chat.openai.com` |
| Google Gemini | `gemini.google.com` |
| Claude | `claude.ai` |

---

## 📦 Installation

### From source (unpacked)

1. **Download** — clone this repository or grab the ZIP (green **Code** button → *Download ZIP*) and extract it to a **permanent folder** (Chrome loads the extension from this folder on every start; don't delete it afterwards).

   ```
   git clone https://github.com/Ahsanul24/ai-exporter.git
   ```

2. Open Chrome and go to `chrome://extensions`.
3. Toggle **Developer mode** on (top-right corner).
4. Click **Load unpacked** and select the `ai-exporter` folder (the one containing `manifest.json`).
5. Open ChatGPT, Gemini, or Claude — a purple floating button appears at the bottom-right of the page.

### Updating to a new version

Chrome caches content scripts, so after replacing the files you **must**:

1. Go to `chrome://extensions` and click the **reload (circular arrow)** icon on the extension card.
2. **Refresh the chat tab** (F5). Already-open tabs keep running the old script until refreshed — this is the #1 reason updates appear "not applied".
3. Verify: open DevTools (F12) → Console → you should see `[AI Exporter] v3.4.0 active on ...`.

---

## 📖 User Manual

### The floating button

After the page loads, a round purple button with a download arrow sits at the **bottom-right** of every supported chat page. Click it to open the export menu.

### Exporting the latest response

1. Click the floating button.
2. Choose **Export last response** (lightning-bolt icon). The extension auto-detects the most recent AI reply on the page.
3. Choose the output format — **PDF** (red icon) or **Word (.docx)** (blue icon).
4. The file downloads immediately and a confirmation toast appears at the bottom of the screen.

### Exporting specific responses (picker mode — supports multi-select)

Use this to export an older message, several responses at once, or when auto-detect grabs the wrong element:

1. Click the floating button and choose **Click to pick a response** (target icon).
2. A banner appears at the top and the cursor becomes a crosshair. Moving the mouse highlights the element under it with a purple outline.
3. Click each response you want to export. Selected responses get a **green outline with a number badge** showing their order in the final document. Hovering a selected response turns the outline **red dashed** — clicking then deselects it. Selections stay in place while you scroll.
4. Press **Enter** or click the green **Export (n)** button in the banner when you're done selecting.
5. Choose **PDF** or **Word (.docx)** from the format menu — all selected responses are merged into **one document**, in conversation order (top to bottom), separated by horizontal rules.
6. Press **Esc** — or click the **✕** in the banner — at any time to cancel picking.

> **Tip:** Picker mode exports exactly the elements you click — you can select a single code block, one table, several answers from different parts of the conversation, or an entire conversation container.

### Output files

Downloads are named:

```
AIO-<Site>-response-<YYYY-MM-DD-HH-MM-SS>.pdf / .docx
```

Example: `AIO-ChatGPT-response-2026-07-15-14-30-05.pdf`

### What gets exported

| Content | PDF | Word |
|---|---|---|
| Headings (H1–H6) | ✔ sized & bold | ✔ real heading styles |
| Bold / italic / inline code | ✔ | ✔ |
| Code blocks | ✔ monospace, shaded, wide blocks auto-shrink | ✔ shaded monospace |
| Lists (nested, ordered/unordered) | ✔ | ✔ |
| Tables | ✔ bordered, auto-fit | ✔ bordered |
| Block quotes | ✔ side rule | ✔ indented, side rule |
| Display math (LaTeX) | ✔ 2D layout engine (KaTeX-like) | ✔ native editable Word equations (OMML) |
| Inline math | linear text with real symbols (`π`, `√`, `r³`) | linear text with real symbols |
| Bold-only pseudo-headings (`**Step 1:**`) | ✔ upsized | ✔ upsized |

### Troubleshooting

| Problem | Fix |
|---|---|
| Floating button doesn't appear | Reload the extension at `chrome://extensions`, then refresh the tab. Check the site is in the supported list. |
| "Couldn't auto-detect a response" | The site changed its markup — use **picker mode** (always works). |
| Export looks stale / fixes "not applied" | The tab is running the old cached script — hit the reload icon on the extension card **and** refresh the tab. |
| Wrong element exported | Use picker mode and click the exact message body. |
| Console check | DevTools (F12) → Console should log `[AI Exporter] v3.4.0 active on <Site>`. |

### Known limitations

- Images inside responses are not embedded (text-focused exporter).
- Exotic LaTeX (matrices, integrals with limits, multi-line `align` blocks) falls back to best-effort plain text.
- Wide ASCII diagrams in code blocks auto-shrink to fit rather than wrap (preserving alignment).
- Auto-detect selectors can lapse when a site redesigns; picker mode always works.

---

## 🛠 Developer Guide

### Project structure

```
ai-exporter/
├── manifest.json        # MV3 manifest — matches, permissions, script load order
├── content.js           # everything: detection, extraction, PDF + DOCX renderers, UI
├── styles.css           # floating button, menus, picker highlight, toasts
├── icons/               # extension icons (16/48/128 px)
└── lib/
    ├── jspdf.umd.min.js # PDF text/vector API (bundled locally, MV3-compliant)
    ├── jszip.min.js     # ZIP writer used to assemble the .docx (OOXML) package
    ├── aie-fonts.js     # subsetted DejaVu Sans + Mono, base64, registered into jsPDF
    └── html-docx.js     # legacy (pre-3.3 Word path) — no longer loaded by the manifest
```

There is **no build step** — edit, reload the extension, refresh the tab.

### Architecture

The exporter never screenshots or forwards the site's raw HTML (fragile: KaTeX's absolute-positioned markup garbles text order in Word; html2canvas can't parse modern `oklch()` colors, so screenshot-PDFs come out blank). Instead, `content.js` runs a four-stage pipeline:

```
DOM message element
   │  1. detection      AUTO_SELECTORS per site → findLastAssistantMessage()
   ▼
structured blocks       2. extraction   extractBlocks(el)
   │                    block = heading | para | code | list | table | quote | hr
   │                    runs  = [{text, bold, italic, code}]
   │                    display math keeps its raw LaTeX (block.tex)
   ├────────────► 3a. PDF   buildPdf(blocks)   — jsPDF text API + 2D math engine
   └────────────► 3b. DOCX  buildDocxBlob(blocks) — OOXML built by hand, zipped with JSZip;
                            display math emitted as OMML (Word's native equation XML)
```

Key sections of `content.js` (numbered banner comments in the file):

1. **Auto-detect** — per-site CSS selector lists (`AUTO_SELECTORS`), falling back to generic `.markdown` / `.prose` selectors.
2. **Math extraction** — KaTeX/MathML → plain text with real Unicode symbols, plus `parseTex()`: a small LaTeX parser producing an AST (`seq / var / text / frac / sqrt / scripts / box`) shared by both renderers.
3. **DOM → blocks** — one walk of the message element; junk (buttons, avatars, sr-only spans) is filtered out.
4. **PDF renderer** — pagination, wrapped runs, shaded code blocks, table auto-fit, and the 2D math engine (measure pass + draw pass over the LaTeX AST).
5. **Word renderer** — hand-built OOXML (`document.xml`, styles, numbering) zipped with JSZip; the same LaTeX AST is converted to OMML so equations are editable in Word.
6. **Download helpers** — filename stamping and blob download.
7. **UI** — floating button, menus (SVG badge icons), crosshair picker, toasts.

### Adding / fixing a site

Auto-detect selectors live at the top of `content.js`:

```js
const AUTO_SELECTORS = {
  ChatGPT: ['[data-message-author-role="assistant"]', ...],
  Claude:  ['[data-testid="chat-message"][data-is-streaming="false"]', ...],
  Gemini:  ["message-content", ...],
};
```

To support a new site:

1. Add its URL patterns to `host_permissions` **and** `content_scripts[0].matches` in `manifest.json`.
2. Add a `SITE` mapping for its hostname near the top of `content.js`.
3. Add a selector list to `AUTO_SELECTORS` that matches the site's assistant-message container (most-specific first — the first selector with a non-empty match wins, scanning from the last message backwards).

### Debugging helpers

On any chat page, the content script exposes:

```js
__aieDebug.findLastAssistantMessage()   // what auto-detect would grab
__aieDebug.extractBlocks($0)            // extraction result for the element inspected in DevTools
```

Console logging is prefixed with `[AI Exporter]`.

### UI conventions

- All injected elements use `aie-`prefixed ids/classes and maximum z-indexes to avoid colliding with host-page styles (`all: initial` / `all: unset` resets).
- Icons are inline SVGs (no emoji): gradient "badge" tiles in the menus, stroke icons in the floating button and toasts. Gradient `id`s are `aie-`prefixed so they can't clash with the host page's SVG defs.
- Menu click handlers resolve the button via `e.target.closest(".aie-menu-item")` because clicks may land on the SVG icon inside the button.

### Manual test checklist

Before releasing, on each supported site export (both PDF and Word):

- a response with headings, bold text, and inline code
- a fenced code block (plus one wide ASCII diagram)
- a nested list and a table
- a response with display math — fractions, `\sqrt{}`, superscripts, `\boxed{}` (e.g. ask the AI to "derive orbital velocity with LaTeX math")
- picker mode + Esc to cancel
- dark theme on the site (PDF must stay black-on-white)

Bump `VERSION` in `content.js` **and** `version` in `manifest.json` together.

### Contributing

Issues and pull requests are welcome. Please include:

- the site (ChatGPT / Gemini / Claude), browser version, and extension version (from the console log),
- for export bugs: a minimal prompt that reproduces the broken output, plus the exported file.

---

## 🔒 Privacy

The extension runs entirely in your browser. It requests only `downloads`, `storage`, and host permissions for the three chat sites. Nothing is sent anywhere — no analytics, no external requests (all libraries are bundled locally, as required by Manifest V3).


## Developer info

- Ahsanul Imam Ovi
- Software Engineer at NaniteX