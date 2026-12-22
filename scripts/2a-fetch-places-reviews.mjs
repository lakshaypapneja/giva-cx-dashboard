#!/usr/bin/env node
/**
 * 2a-fetch-places-reviews.mjs
 * Fetches Google Places API (New) reviews (up to 5 most-relevant reviews per store)
 * for all discovered GIVA stores. Gives baseline reviews and often surfaces older
 * relevant reviews that help establish earliest_review_date.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-stores.json');
const OUT_PATH = path.join(RAW_DIR, 'places-reviews.json');

const GOOGLE_KEY = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
if (!GOOGLE_KEY) {
  console.error('Missing GOOGLE_PLACES_API_KEY');
  process.exit(1);
}

async function main() {
  const disc = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const stores = disc.stores.filter((s) => !/\b(makeovers?|couture|attires?)\b/i.test(s.name));

  const results = {};
  let cursor = 0;
  let totalReviews = 0;
  let beforeCutoff = 0;
  const cutoff = '2025-06-22';

  async function worker() {
    while (cursor < stores.length) {
      const idx = cursor++;
      const s = stores[idx];
      if ((s.total_review_count || 0) === 0) {
        results[s.place_id] = [];
        continue;
      }
      try {
        const res = await fetch(`https://places.googleapis.com/v1/places/${s.place_id}`, {
          headers: {
            'X-Goog-Api-Key': GOOGLE_KEY,
            'X-Goog-FieldMask': 'id,reviews',
          },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          results[s.place_id] = [];
          continue;
        }
        const json = await res.json();
        const revs = (json.reviews || []).map((r) => ({
          stars: typeof r.rating === 'number' ? r.rating : null,
          date: r.publishTime ? String(r.publishTime).slice(0, 10) : null,
          text: String(r.text?.text || r.originalText?.text || '').replace(/\s+/g, ' ').trim(),
          owner_reply: false,
          owner_reply_date: null,
          source: 'google_places',
        })).filter((r) => r.stars !== null && r.date);
        results[s.place_id] = revs;
        totalReviews += revs.length;
        const earliest = revs.map((r) => r.date).sort()[0];
        if (earliest && earliest < cutoff) beforeCutoff++;
      } catch {
        results[s.place_id] = [];
      }
    }
  }

  await Promise.all(Array.from({ length: 12 }, () => worker()));
  fs.writeFileSync(OUT_PATH, JSON.stringify(results));
  console.log(`Fetched Google Places reviews for ${stores.length} stores.`);
  console.log(`Total reviews: ${totalReviews} | Stores with earliest review < ${cutoff}: ${beforeCutoff}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
