# GIVA Store Review Audit - India

Public Google Maps review audit of GIVA retail stores across India, store by store, as of **2026-12-22**.

- **Plain static site**: `index.html` + `data/stores.json` — no build step, no backend, no API keys. Deployable directly to GitHub Pages.
- **Public data only**: Uses only publicly visible Google Maps listings and reviews. Not a customer survey; nothing on the page describes company practice.

## Files

- `index.html` — Single-page interactive audit dashboard (headline KPIs, cohort comparison, metro vs non-metro, city table, Bottom 25 with verbatim quoted reviews, Bottom 25 vs Top 25 failure themes, separate low-data table, filters, and CSV export).
- `data/stores.json` — Cleaned, deduplicated store dataset (396 discovered India outlets; 40 qualifying stores with 30+ written reviews; 356 low-data outlets excluded from all averages and rankings).
- `scripts/` — Reproducible collection and build scripts (`1-discover-stores.mjs`, `2a-fetch-places-reviews.mjs`, `2-scrape-reviews.mjs`, `3-build-stores-json.mjs`).

## Local Preview

```bash
python3 -m http.server 8765
```

Open `http://localhost:8765/`.
