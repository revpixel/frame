# Changelog

## 1.2.0

Annotation update.

- Annotations are now objects you can select, move, resize, restyle and delete until you save or copy, with Redo (`Ctrl+Shift+Z` / `Ctrl+Y`) alongside Undo.
- New annotation tools: numbered steps (automatic renumbering, reorder with ◀ ▶ or `[` `]`), spotlight (rectangle or ellipse, adjustable dimming), magnify (1.5×–4× callout with optional connector, sampled from the full-resolution capture), emoji stamps (bundled offline picker: search, categories, skin tones), and cursor / click markers.
- Annotations now always sit above redactions; magnify shows redactions, never what's under them.
- Bundled emoji-picker-element 1.30.2 and its English emoji data (Apache-2.0). No new permissions; no network requests.

## 1.0.0

First release.

- Full page, Select area and Visible capture.
- Full-page engine: fixed/sticky UI shown once, lazy-content pre-scroll, inner scroll containers, HiDPI, automatic split into parts for very tall pages, clean stop when you switch tabs.
- Capture delay (Off, 3, 5, 10 s) from the popup, with an on-page countdown that never appears in the capture; Esc cancels.
- Result tab: copy, save as PNG/JPEG/WebP, crop, redact (solid or pixelate), annotate (arrow, rectangle, freehand, text, highlight), undo.
- Filename templates, optional embedded capture metadata, save-to-Downloads or ask-where-to-save.
- Settings with About/Help and Copy diagnostic info.
