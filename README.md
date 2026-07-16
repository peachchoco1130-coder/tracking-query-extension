# Tracking Query Extension Concept

A privacy-safe Chrome Side Panel prototype that starts an analytics query from
the product page: select an element, review candidate events, confirm a metric
and time range, then inspect the generated SQL and demo result.

## Public-scope note

This repository contains no production event dictionary, tracking data,
company domains, internal table names, credentials, cookies, tokens or private
analytics endpoints. The network adapter returns synthetic data. The project is
published to demonstrate the interaction and technical concept only.

## Try it

1. Open `chrome://extensions` and enable Developer mode.
2. Choose **Load unpacked** and select this folder.
3. Open `https://example.com`, then launch the extension side panel.
4. Select a page element or choose one of the synthetic demo events.

## Architecture

- `content_script.js`: element-selection overlay and page fingerprinting
- `lib/match.js`: candidate ranking from accessible element context
- `lib/sql.js`: time and metric presets plus generic SQL generation
- `lib/analytics-adapter.js`: intentionally mocked analytics adapter
- `panel/`: side-panel state, controls and result presentation
- `presets/`: two synthetic events and one demo scenario

## Tests

```bash
node test.mjs
```

## Adapting it

Replace `lib/analytics-adapter.js` with an adapter for an analytics service you are
authorized to use, update the generic schema in `lib/sql.js`, provide your own
event catalog, and narrow `host_permissions` in `manifest.json` to your product.

## License

MIT
