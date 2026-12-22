#!/usr/bin/env node
/**
 * 3-build-stores-json.mjs
 * Merges discovered GIVA India stores, Apify scraped reviews, Pass 2 earliest-date probes,
 * and Google Places API baseline reviews into data/stores.json.
 * Enforces the 30+ written-review threshold strictly:
 *   - stores (>=30 written reviews): enter averages, cohort/metro/city comparisons, rankings, themes
 *   - low_data_stores (<30 written reviews): separate table, excluded from all averages & rankings
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-stores.json');
const CP_PATH = path.join(RAW_DIR, 'apify-reviews-checkpoint.json');
const P2_PATH = path.join(RAW_DIR, 'apify-pass2-earliest.json');
const PL_PATH = path.join(RAW_DIR, 'places-reviews.json');
const OUT_PATH = path.join(ROOT, 'data', 'stores.json');

const SCRAPE_DATE = '2026-12-22';
const CUTOFF_18M = '2025-06-22';
const WRITTEN_THRESHOLD = 30;
const REVIEW_SAMPLE_CAP = 48;

const METRO_CITIES = new Set([
  'New Delhi', 'Gurugram', 'Noida', 'Greater Noida', 'Ghaziabad', 'Faridabad',
  'Mumbai', 'Navi Mumbai', 'Thane', 'Kalyan', 'Vasai-Virar', 'Mira Bhayandar',
  'Bengaluru', 'Hyderabad', 'Chennai', 'Kolkata', 'Howrah', 'Pune', 'Ahmedabad', 'Gandhinagar',
]);

function normalizeCityFinal(city, state, address) {
  const c = (city || '').trim();
  const hay = `${c} ${address || ''}`.toLowerCase();
  if (/egattur/i.test(c) || (/marina mall/i.test(hay) && /tamil nadu/i.test(state || ''))) return 'Chennai';
  if (/mulashi|pimpri|chinchwad|wakad|hinjewadi|punawale/i.test(c)) return 'Pune';
  if (/doddathoguru|bommasandra|bengaluru|bangalore/i.test(c)) return 'Bengaluru';
  if (/serilingampalle|secunderabad|hyderabad|kukatpally|miyapur/i.test(c)) return 'Hyderabad';
  if (/mira bhayandar|mira road/i.test(c)) return 'Mumbai';
  if (/new town|bidhannagar|rajarhat|salt lake/i.test(c) && /west bengal/i.test(state || '')) return 'Kolkata';
  return c || 'Unknown';
}

function makeShortName(name, city) {
  // Clean long SEO titles like "GIVA Silver & Gold Jewellery | Indiranagar | Lab Grown Diamonds"
  let s = name
    .replace(/\|\s*Lab\s*Grown\s*Diamonds?.*$/i, '')
    .replace(/GIVA\s+Silver\s*&\s*Gold\s+(?:Flagship\s+)?Jewellery\s*(?:Store)?\s*[\|\-–:]?\s*/i, 'GIVA — ')
    .replace(/GIVA\s+Fine\s+Jewellery\s*(?:Store)?\s*[\|\-–:]?\s*/i, 'GIVA — ')
    .replace(/^GIVA\s*[\|\-–:]\s*/i, 'GIVA — ')
    .replace(/\s*\|\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^GIVA\s*—\s*$/i.test(s)) s = `GIVA — ${city}`;
  return s;
}

const THEMES = {
  billing: /\b(bill|billing|invoice|receipt|payment|charged|overcharg|price|pricing|gst|discount|voucher|coupon|cashier|upi|card|refund\s*amount|making\s*charge|hidden\s*charge|double\s*charge|money\s*deducted)\b/i,
  exchange_return: /\b(exchange|return|refund|replace|replacement|warranty|guarantee|buyback|buy\s*back|policy|policies|repair|credit\s*note|store\s*credit|6\s*month|six\s*month|replat|plating\s*service)\b/i,
  wait_counter: /\b(wait|waiting|queue|line|slow|took\s*(?:so\s*)?long|time\s*waste|waste\s*(?:of\s*)?(?:my\s*)?time|delay|delayed|hours?|minutes?|counter|ignored|no\s*one\s*attended|nobody\s*attended|busy\s*on\s*phone|unattended|kept\s*us\s*waiting|rush|rushed)\b/i,
  product_quality: /\b(quality|tarnish|black|blacken|fade|faded|fading|polish|plating|plated|broke|broken|break|damage|damaged|defect|defective|fake|artificial|stone\s*fell|stones?\s*came\s*off|loose|shine|colour|color|rust|silver\s*value|purity|cheap|fragile|clasp|chain\s*broke|discolor|dull|oxidiz|peel)\b/i,
  staff_service: /\b(staff|rude|arrogant|unprofessional|behaviour|behavior|attitude|sales\s*(?:person|executive|girl|boy|man|staff)|manager|service|pathetic|horrible|worst\s*experience|mislead|lied|cheated|call|calls|spam|promotional)\b/i,
};

function cleanReviewText(txt) {
  return String(txt || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyThemes(text) {
  const hits = [];
  for (const [k, rx] of Object.entries(THEMES)) {
    if (rx.test(text)) hits.push(k);
  }
  return hits;
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round(v, d = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function mergeReviews(apifyRevs, placesRevs) {
  const seen = new Set();
  const out = [];
  // Apify first so owner_reply metadata is preserved
  for (const r of [...(apifyRevs || []), ...(placesRevs || [])]) {
    const cleanText = cleanReviewText(r.text);
    const key = `${r.date || ''}|${r.stars}|${cleanText.toLowerCase().slice(0, 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      stars: r.stars,
      date: r.date,
      text: cleanText,
      owner_reply: Boolean(r.owner_reply),
      owner_reply_date: r.owner_reply_date || null,
    });
  }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return out;
}

function main() {
  const disc = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const cp = JSON.parse(fs.readFileSync(CP_PATH, 'utf8'));
  const p2 = fs.existsSync(P2_PATH) ? JSON.parse(fs.readFileSync(P2_PATH, 'utf8')) : { earliestByPid: {} };
  const pl = fs.existsSync(PL_PATH) ? JSON.parse(fs.readFileSync(PL_PATH, 'utf8')) : {};

  const rawStores = disc.stores.filter((s) => !/\b(makeovers?|couture|attires?)\b/i.test(s.name));

  const qualifying = [];
  const lowData = [];

  for (const s of rawStores) {
    const city = normalizeCityFinal(s.city, s.state, s.address);
    const metro = METRO_CITIES.has(city) || /^delhi$/i.test(s.state || '');
    const apifyRevs = cp.byPid[s.place_id] || [];
    const placesRevs = pl[s.place_id] || [];
    const merged = mergeReviews(apifyRevs, placesRevs);
    const written = merged.filter((r) => r.text.length > 0).slice(0, 300);

    const allDates = [
      ...merged.map((r) => r.date),
      p2.earliestByPid?.[s.place_id],
    ].filter(Boolean).sort();
    const earliest = allDates[0] || null;

    const fullHistoryCaptured = apifyRevs.length > 0 && (s.total_review_count <= apifyRevs.length + 5);
    const provenMature = Boolean(earliest && earliest < CUTOFF_18M);
    const earliestComplete = fullHistoryCaptured || provenMature;

    let cohort = 'mature';
    let cohortBasis = 'high_volume_capped_sample';
    if (provenMature) {
      cohort = 'mature';
      cohortBasis = 'first_review_before_18m';
    } else if (fullHistoryCaptured && earliest && earliest >= CUTOFF_18M) {
      cohort = 'last_18m';
      cohortBasis = 'first_review_within_18m';
    } else if (!apifyRevs.length) {
      cohort = null;
      cohortBasis = 'insufficient_sample';
    } else {
      // High-volume store (>50 reviews) where 48 newest reviews do not reach listing creation
      cohort = 'mature';
      cohortBasis = 'high_volume_capped_sample';
    }

    if (written.length >= WRITTEN_THRESHOLD) {
      const starsArr = written.map((r) => r.stars);
      const writtenAvg = starsArr.reduce((a, b) => a + b, 0) / starsArr.length;
      const writtenMed = median(starsArr);

      const lowStarRevs = written.filter((r) => r.stars <= 2);
      const unansweredLow = lowStarRevs.filter((r) => !r.owner_reply);

      const themeCounts = {
        billing: 0,
        exchange_return: 0,
        wait_counter: 0,
        product_quality: 0,
        staff_service: 0,
      };
      const quotedReviews = lowStarRevs.map((r) => {
        const hits = classifyThemes(r.text);
        for (const h of hits) themeCounts[h]++;
        return {
          stars: r.stars,
          date: r.date,
          text: r.text.length > 320 ? `${r.text.slice(0, 317)}...` : r.text,
          owner_reply: r.owner_reply,
          themes: hits,
        };
      });

      qualifying.push({
        place_id: s.place_id,
        name: s.name,
        short_name: makeShortName(s.name, city),
        address: s.address,
        city,
        state: s.state,
        metro,
        lat: round(s.lat, 5),
        lng: round(s.lng, 5),
        format: s.format,
        google_maps_url: s.google_maps_url,
        rating: s.rating,
        total_review_count: s.total_review_count,
        scraped_review_count: merged.length,
        written_review_count: written.length,
        written_avg_rating: round(writtenAvg, 2),
        written_median_rating: round(writtenMed, 1),
        low_star_count: lowStarRevs.length,
        low_star_share: round((lowStarRevs.length / written.length) * 100, 1),
        unanswered_low_star_count: unansweredLow.length,
        unanswered_low_star_share: lowStarRevs.length
          ? round((unansweredLow.length / lowStarRevs.length) * 100, 1)
          : null,
        reply_rate_low_star: lowStarRevs.length
          ? round(((lowStarRevs.length - unansweredLow.length) / lowStarRevs.length) * 100, 1)
          : null,
        earliest_review_date: earliest,
        earliest_date_complete: earliestComplete,
        cohort,
        cohort_basis: cohortBasis,
        themes: themeCounts,
        quoted_reviews: quotedReviews,
      });
    } else {
      lowData.push({
        place_id: s.place_id,
        name: s.name,
        short_name: makeShortName(s.name, city),
        address: s.address,
        city,
        state: s.state,
        metro,
        lat: round(s.lat, 5),
        lng: round(s.lng, 5),
        format: s.format,
        google_maps_url: s.google_maps_url,
        rating: s.rating,
        total_review_count: s.total_review_count,
        written_review_count: written.length,
        earliest_review_date: earliest,
        reason: s.total_review_count < WRITTEN_THRESHOLD ? 'under_30_total_reviews' : 'under_30_written_sampled',
      });
    }
  }

  // Sort qualifying by written_avg_rating asc, then low_star_share desc (worst first)
  qualifying.sort((a, b) =>
    a.written_avg_rating - b.written_avg_rating ||
    b.low_star_share - a.low_star_share ||
    (a.rating || 5) - (b.rating || 5)
  );
  lowData.sort((a, b) => (b.total_review_count || 0) - (a.total_review_count || 0));

  const mature = qualifying.filter((s) => s.cohort === 'mature');
  const new18 = qualifying.filter((s) => s.cohort === 'last_18m');
  const avg = (arr, fn) => arr.length ? arr.reduce((sum, x) => sum + fn(x), 0) / arr.length : null;
  const totalWritten = qualifying.reduce((s, x) => s + x.written_review_count, 0);
  const totalLow = qualifying.reduce((s, x) => s + x.low_star_count, 0);
  const totalUnansweredLow = qualifying.reduce((s, x) => s + x.unanswered_low_star_count, 0);

  const output = {
    meta: {
      title: 'GIVA Store Review Audit - India',
      scrape_date: SCRAPE_DATE,
      cohort_cutoff_date: CUTOFF_18M,
      qualifying_threshold_written: WRITTEN_THRESHOLD,
      review_sample_cap: REVIEW_SAMPLE_CAP,
      reference_footprint: {
        reported_stores: 425,
        reported_as_of: 'Nov 2026',
        planned_fy27: 160,
        reported_metro_share_pct: 70,
      },
      discovered_outlets: rawStores.length,
      discovered_metro_count: rawStores.filter((s) => METRO_CITIES.has(normalizeCityFinal(s.city, s.state, s.address)) || /^delhi$/i.test(s.state || '')).length,
      qualifying_outlets: qualifying.length,
      low_data_outlets: lowData.length,
      total_written_reviews_qualifying: totalWritten,
      total_low_star_qualifying: totalLow,
      unanswered_low_star_qualifying: totalUnansweredLow,
      unanswered_low_star_share_pct: totalLow ? round((totalUnansweredLow / totalLow) * 100, 1) : 0,
      mature_count: mature.length,
      last_18m_count: new18.length,
      mature_avg_rating: round(avg(mature, (s) => s.rating), 2),
      last_18m_avg_rating: round(avg(new18, (s) => s.rating), 2),
      mature_written_avg_rating: round(avg(mature, (s) => s.written_avg_rating), 2),
      last_18m_written_avg_rating: round(avg(new18, (s) => s.written_avg_rating), 2),
      accent_palette: {
        primary: '#E9718B',
        deep: '#5A1A31',
        tint: '#FCEBEF',
        ink: '#121212',
        bg: '#FAF8F7',
        source: 'Sampled from giva.co (primary button #E9718B and header/brand burgundy #5A1A31)',
      },
      data_sources: [
        'Google Places API (New) — India store discovery & baseline listing metadata',
        'Apify compass/google-maps-reviews-scraper — newest reviews, star ratings & owner replies',
      ],
    },
    stores: qualifying,
    low_data_stores: lowData,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
  const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);

  console.log('=== BUILD STORES.JSON COMPLETE ===');
  console.log(`File: ${OUT_PATH} (${kb} KB)`);
  console.log(`Discovered outlets: ${output.meta.discovered_outlets} (Metro: ${output.meta.discovered_metro_count} / ${((output.meta.discovered_metro_count / output.meta.discovered_outlets) * 100).toFixed(1)}%)`);
  console.log(`Qualifying (>=30 written): ${qualifying.length} | Low-data (<30 written): ${lowData.length}`);
  console.log(`Cohort: Last 18m = ${new18.length} (listing ${output.meta.last_18m_avg_rating}★, written ${output.meta.last_18m_written_avg_rating}★) vs Mature = ${mature.length} (listing ${output.meta.mature_avg_rating}★, written ${output.meta.mature_written_avg_rating}★)`);
  console.log(`Written reviews (qualifying): ${totalWritten} | 1-2★: ${totalLow} (${((totalLow / totalWritten) * 100).toFixed(1)}%) | Unanswered 1-2★: ${totalUnansweredLow} (${output.meta.unanswered_low_star_share_pct}%)`);
}

main();
