# emoji-picker-element (vendored)

- emoji-picker-element 1.30.2, Apache-2.0 (LICENSE): picker.js, database.js
- emoji-picker-element-data 1.9.0, Apache-2.0 (LICENSE-data): data.json (English, from Emojibase / Unicode CLDR)

Copied by `tools/vendor-emoji.mjs` (`npm run vendor`). Changes from upstream: the default
data source is `./data.json` instead of a CDN URL, and source-map comments are removed.
Everything runs locally; the picker makes no network requests.
