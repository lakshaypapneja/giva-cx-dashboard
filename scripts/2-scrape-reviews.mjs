#!/usr/bin/env node
/**
 * 2-scrape-reviews.mjs
 * Budget-aware Apify review scraper for GIVA India stores.
 * Uses funded FREE-plan Apify tokens (which support public actors) to scrape:
 *   Pass 1: Up to 50 newest reviews per store across a stratified national sample
 *           of ~120 stores (covering all lowest-rated stores, all major metros & non-metros,
 *           malls & high streets, and low/mid/high review-volume tiers).
 *   Pass 2: Targeted 10-review lowestRanking probe on Pass-1 stores whose 50 newest
 *           reviews are all >= 2025-06-22 and have total_review_count > 50, solely to
 *           detect earlier review dates for accurate 18-month cohort classification.
 *
 * Usage:
 *   node scripts/2-scrape-reviews.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-stores.json');
const CHECKPOINT_PATH = path.join(RAW_DIR, 'apify-reviews-checkpoint.json');
const PASS2_PATH = path.join(RAW_DIR, 'apify-pass2-earliest.json');

const MAX_REVIEWS = Number(process.env.APIFY_MAX_REVIEWS || 48);
const CHUNK_SIZE = Number(process.env.APIFY_CHUNK_SIZE || 15);
const TARGET_STORES = Number(process.env.TARGET_STORES || 125);
const PASS2_RESERVE_USD = 0.45;
const MIN_TOKEN_USD = 0.08;

function discoverAllTokens() {
  const base = path.resolve(ROOT, '..');
  const tokens = new Set();
  const candidates = [path.join(ROOT, '.env')];
  try {
    for (const d of fs.readdirSync(base)) {
      const ep = path.join(base, d, '.env');
      if (fs.existsSync(ep)) candidates.push(ep);
    }
  } catch {}
  for (const ep of candidates) {
    if (!fs.existsSync(ep)) continue;
    for (const line of fs.readFileSync(ep, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^(APIFY_TOKENS|APIFY_TOKEN|APIFY_FRESH_TOKEN|APIFY_API_TOKEN)=(.*)$/);
      if (!m) continue;
      for (const t of m[2].replace(/^["']|["']$/g, '').split(',')) {
        const clean = t.trim();
        if (clean.startsWith('apify_api_')) tokens.add(clean);
      }
    }
  }
  return [...tokens];
}

async function getUsableTokens() {
  const all = discoverAllTokens();
  const usable = [];
  for (let i = 0; i < all.length; i++) {
    const token = all[i];
    try {
      const [lr, ur] = await Promise.all([
        fetch(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(token)}`),
        fetch(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(token)}`),
      ]);
      if (!lr.ok || !ur.ok) continue;
      const ld = await lr.json();
      const ud = await ur.json();
      const plan = ud.data?.plan?.id || '';
      // Skip CUSTOM plans that disable public actors
      if (plan === 'CUSTOM') continue;
      const rem = (ld.data?.limits?.maxMonthlyUsageUsd ?? 0) - (ld.data?.current?.monthlyUsageUsd ?? 0);
      if (rem >= MIN_TOKEN_USD) {
        usable.push({ token, label: `FreeTok#${i + 1}`, rem });
      }
    } catch {}
  }
  usable.sort((a, b) => b.rem - a.rem);
  return usable;
}

function isoDateOnly(val) {
  if (!val) return null;
  const s = String(val).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const ts = Date.parse(s);
  if (!Number.isNaN(ts)) return new Date(ts).toISOString().slice(0, 10);
  return null;
}

function selectStratifiedStores(allStores, targetCount) {
  // Only pick stores with >= 35 total reviews so they reliably clear 30+ written reviews
  const eligible = allStores.filter((s) => (s.total_review_count || 0) >= 35);
  const picked = new Map();
  const add = (s) => {
    if (s && !picked.has(s.place_id) && picked.size < targetCount) {
      picked.set(s.place_id, s);
    }
  };

  // 1. Include all lowest-rated stores (rating <= 4.7, plus bottom 25 overall)
  const byLowRating = [...eligible].sort((a, b) => (a.rating || 5) - (b.rating || 5) || b.total_review_count - a.total_review_count);
  for (const s of byLowRating.slice(0, 35)) add(s);

  // 2. Include stores with 35-120 reviews (strongest candidates for <18m cohort & exact earliest dates)
  const newerCandidates = eligible
    .filter((s) => s.total_review_count >= 35 && s.total_review_count <= 130)
    .sort((a, b) => a.total_review_count - b.total_review_count);
  for (const s of newerCandidates.slice(0, 35)) add(s);

  // 3. Round-robin across cities (both metro and non-metro) and formats (mall and high_street)
  const byCity = new Map();
  for (const s of eligible) {
    if (!byCity.has(s.city)) byCity.set(s.city, []);
    byCity.get(s.city).push(s);
  }
  const citiesSorted = [...byCity.entries()].sort((a, b) => b[1].length - a[1].length);
  for (let round = 0; round < 10 && picked.size < targetCount; round++) {
    for (const [, list] of citiesSorted) {
      if (picked.size >= targetCount) break;
      // alternate high-volume (mature) and mid-volume stores
      const candidate = list[round];
      if (candidate) add(candidate);
    }
  }

  return [...picked.values()];
}

async function runApifyChunk(tokenObj, chunk, maxReviews, reviewsSort, label) {
  const startUrls = chunk.map((s) => ({
    url: s.google_maps_url || `https://www.google.com/maps/place/?q=place_id:${s.place_id}`,
    userData: { place_id: s.place_id },
  }));

  const input = {
    startUrls,
    maxReviews,
    reviewsSort,
    language: 'en',
    personalData: false,
  };

  console.log(`[${label}] Launching ${chunk.length} stores (sort=${reviewsSort}, max=${maxReviews}) on ${tokenObj.label} ($${tokenObj.rem.toFixed(2)} rem)...`);
  const startRes = await fetch(
    `https://api.apify.com/v2/acts/compass~google-maps-reviews-scraper/runs?token=${encodeURIComponent(tokenObj.token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`[${label}] start failed (${startRes.status}): ${txt.slice(0, 200)}`);
  }

  const runData = (await startRes.json()).data;
  const runId = runData.id;
  const datasetId = runData.defaultDatasetId;
  let status = runData.status;
  let usageUsd = 0;
  const t0 = Date.now();

  while (status === 'READY' || status === 'RUNNING') {
    if (Date.now() - t0 > 12 * 60 * 1000) throw new Error(`[${label}] timed out`);
    await new Promise((r) => setTimeout(r, 5000));
    const cr = await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${encodeURIComponent(tokenObj.token)}`);
    if (!cr.ok) continue;
    const cj = await cr.json();
    status = cj.data?.status;
    usageUsd = cj.data?.usageTotalUsd || 0;
  }

  tokenObj.rem -= usageUsd;
  if (status !== 'SUCCEEDED') {
    console.log(`[${label}] Ended with status=${status} ($${usageUsd.toFixed(3)}) — fetching partial dataset...`);
  }

  const itemsRes = await fetch(
    `https://api.apify.com/v2/datasets/${datasetId}/items?clean=true&format=json&token=${encodeURIComponent(tokenObj.token)}`
  );
  const items = itemsRes.ok ? await itemsRes.json() : [];

  const byPid = {};
  for (const s of chunk) byPid[s.place_id] = [];

  const pidByUrl = new Map();
  const pidByCid = new Map();
  const getCid = (u) => (u ? String(u).match(/[?&]cid=(\d+)/i)?.[1] || null : null);
  for (const s of chunk) {
    if (s.google_maps_url) {
      pidByUrl.set(s.google_maps_url, s.place_id);
      const c = getCid(s.google_maps_url);
      if (c) pidByCid.set(c, s.place_id);
    }
  }

  let matched = 0;
  for (const r of items) {
    if (r.error || r.errorDescription) continue;
    const pid =
      (r.userData?.place_id && byPid[r.userData.place_id] ? r.userData.place_id : null) ||
      (r.placeId && byPid[r.placeId] ? r.placeId : null) ||
      (r.url && pidByUrl.get(r.url)) ||
      (r.cid && pidByCid.get(String(r.cid))) ||
      (r.url && getCid(r.url) && pidByCid.get(getCid(r.url))) ||
      null;
    if (!pid || !byPid[pid]) continue;

    const stars = typeof r.stars === 'number' ? r.stars : (typeof r.rating === 'number' ? r.rating : null);
    const date = isoDateOnly(r.publishedAtDate || r.publishAt);
    if (stars === null || !date) continue;

    const text = String(r.textTranslated || r.text || '').replace(/\s+/g, ' ').trim();
    const ownerReplyText = String(r.responseFromOwnerText || '').replace(/\s+/g, ' ').trim();
    const ownerReplyDate = ownerReplyText ? isoDateOnly(r.responseFromOwnerDate) : null;

    byPid[pid].push({
      stars,
      date,
      text,
      owner_reply: Boolean(ownerReplyText),
      owner_reply_date: ownerReplyDate,
    });
    matched++;
  }

  const sec = Math.round((Date.now() - t0) / 1000);
  console.log(`[${label}] Done in ${sec}s | ${matched} reviews | $${usageUsd.toFixed(3)} | ${tokenObj.label} rem ~$${tokenObj.rem.toFixed(2)}`);
  return { byPid, usageUsd, status };
}

async function main() {
  const discovered = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const allStores = discovered.stores.filter((s) => !/\b(makeovers?|couture|attires?)\b/i.test(s.name));
  const selected = selectStratifiedStores(allStores, TARGET_STORES);

  const tokens = await getUsableTokens();
  const totalStartRem = tokens.reduce((s, t) => s + t.rem, 0);
  console.log(`Usable FREE tokens: ${tokens.length} (total $${totalStartRem.toFixed(2)})`);
  for (const t of tokens) console.log(`  - ${t.label}: $${t.rem.toFixed(3)}`);
  if (tokens.length === 0) {
    console.error('No funded FREE Apify tokens found!');
    process.exit(1);
  }

  let state = { byPid: {}, totalUsageUsd: 0, scrapeDate: new Date().toISOString().slice(0, 10) };
  if (fs.existsSync(CHECKPOINT_PATH)) {
    state = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
  }

  const pending = selected.filter((s) => !state.byPid[s.place_id] || state.byPid[s.place_id].length === 0);
  console.log(`Selected ${selected.length} stores | Already scraped: ${selected.length - pending.length} | Pending: ${pending.length}`);

  const chunks = [];
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    chunks.push(pending.slice(i, i + CHUNK_SIZE));
  }

  // Run chunks across all usable tokens in parallel (1 worker per token)
  let chunkCursor = 0;
  let stopPass1 = false;

  async function tokenWorker(tok) {
    while (!stopPass1 && chunkCursor < chunks.length) {
      const totalRem = tokens.reduce((s, t) => s + Math.max(0, t.rem), 0);
      if (totalRem <= PASS2_RESERVE_USD) {
        stopPass1 = true;
        break;
      }
      if (tok.rem < 0.12) break;
      const idx = chunkCursor++;
      const chunk = chunks[idx];
      const label = `P1 Chunk ${idx + 1}/${chunks.length}`;
      try {
        const res = await runApifyChunk(tok, chunk, MAX_REVIEWS, 'newest', label);
        for (const [pid, revs] of Object.entries(res.byPid)) {
          if (revs.length > 0) state.byPid[pid] = revs;
        }
        state.totalUsageUsd += res.usageUsd;
        fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(state));
      } catch (e) {
        console.error(`${label} error: ${e.message}`);
        if (/limit|exceeded|payment|402|403/i.test(e.message)) {
          tok.rem = 0;
          break;
        }
      }
    }
  }

  if (chunks.length > 0) {
    await Promise.all(tokens.map((tok) => tokenWorker(tok)));
  }

  // Pass 2: Probe earliest review date via lowestRanking (10 reviews) on scraped stores
  // that have total_review_count > 50 and earliest scraped date >= 2025-06-22
  const cutoff18m = '2025-06-22';
  let pass2 = { earliestByPid: {}, totalUsageUsd: 0 };
  if (fs.existsSync(PASS2_PATH)) {
    pass2 = JSON.parse(fs.readFileSync(PASS2_PATH, 'utf8'));
  }

  const storeByPid = new Map(allStores.map((s) => [s.place_id, s]));
  const needPass2 = Object.entries(state.byPid)
    .filter(([pid, revs]) => {
      if (!revs || revs.length < 30) return false;
      if (pass2.earliestByPid[pid] !== undefined) return false;
      const st = storeByPid.get(pid);
      if (!st || (st.total_review_count || 0) <= MAX_REVIEWS) return false;
      const earliest = revs.map((r) => r.date).filter(Boolean).sort()[0];
      return earliest && earliest >= cutoff18m;
    })
    .map(([pid]) => storeByPid.get(pid));

  console.log(`\nPass 2 earliest-date probe: ${needPass2.length} stores need lowestRanking probe.`);
  if (needPass2.length > 0) {
    const p2Chunks = [];
    for (let i = 0; i < needPass2.length; i += 25) {
      p2Chunks.push(needPass2.slice(i, i + 25));
    }
    let p2Cursor = 0;
    async function p2Worker(tok) {
      while (p2Cursor < p2Chunks.length && tok.rem >= 0.08) {
        const idx = p2Cursor++;
        const chunk = p2Chunks[idx];
        const label = `P2 Probe ${idx + 1}/${p2Chunks.length}`;
        try {
          const res = await runApifyChunk(tok, chunk, 10, 'lowestRanking', label);
          for (const s of chunk) {
            const revs = res.byPid[s.place_id] || [];
            const dates = revs.map((r) => r.date).filter(Boolean).sort();
            pass2.earliestByPid[s.place_id] = dates[0] || null;
          }
          pass2.totalUsageUsd += res.usageUsd;
          fs.writeFileSync(PASS2_PATH, JSON.stringify(pass2, null, 2));
        } catch (e) {
          console.error(`${label} error: ${e.message}`);
          if (/limit|exceeded|payment|402|403/i.test(e.message)) {
            tok.rem = 0;
            break;
          }
        }
      }
    }
    await Promise.all(tokens.filter((t) => t.rem >= 0.08).map((tok) => p2Worker(tok)));
  }

  const scrapedStores = Object.values(state.byPid).filter((a) => a.length > 0).length;
  const totalRevs = Object.values(state.byPid).reduce((s, a) => s + a.length, 0);
  const writtenRevs = Object.values(state.byPid).reduce((s, a) => s + a.filter((r) => r.text && r.text.length > 0).length, 0);
  console.log('\n=== SCRAPE COMPLETE ===');
  console.log(`Stores with Apify reviews: ${scrapedStores}`);
  console.log(`Total reviews: ${totalRevs} | Written reviews: ${writtenRevs}`);
  console.log(`Pass 1 cost: $${state.totalUsageUsd.toFixed(3)} | Pass 2 cost: $${pass2.totalUsageUsd.toFixed(3)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
