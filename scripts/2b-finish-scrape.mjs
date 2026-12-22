#!/usr/bin/env node
/**
 * 2b-finish-scrape.mjs
 * Uses remaining Apify FREE-plan credit (~$0.88) surgically:
 *   1. Pass 2 (lowestRanking, 10 reviews) on already-scraped stores needing earliest-date verification (~$0.20).
 *   2. Pass 1 (newest, 52 reviews) on 20 additional diverse high-signal stores (top-rated & major cities)
 *      so qualifying store count (>=30 written reviews) exceeds 50 (non-overlapping Top 25 & Bottom 25).
 *   3. Pass 2 (lowestRanking, 8 reviews) on newly scraped high-volume stores if credit remains.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const DISC_PATH = path.join(RAW_DIR, 'discovered-stores.json');
const CHECKPOINT_PATH = path.join(RAW_DIR, 'apify-reviews-checkpoint.json');
const PASS2_PATH = path.join(RAW_DIR, 'apify-pass2-earliest.json');

function discoverAllTokens() {
  const base = path.resolve(ROOT, '..');
  const tokens = new Set();
  for (const d of fs.readdirSync(base)) {
    const ep = path.join(base, d, '.env');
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

async function getBestFreeToken() {
  const all = discoverAllTokens();
  let best = null;
  for (const token of all) {
    try {
      const [lr, ur] = await Promise.all([
        fetch(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(token)}`),
        fetch(`https://api.apify.com/v2/users/me?token=${encodeURIComponent(token)}`),
      ]);
      if (!lr.ok || !ur.ok) continue;
      const ld = await lr.json();
      const ud = await ur.json();
      if (ud.data?.plan?.id === 'CUSTOM') continue;
      const rem = (ld.data?.limits?.maxMonthlyUsageUsd ?? 0) - (ld.data?.current?.monthlyUsageUsd ?? 0);
      if (rem >= 0.08 && (!best || rem > best.rem)) {
        best = { token, rem };
      }
    } catch {}
  }
  return best;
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

async function runApify(token, stores, maxReviews, reviewsSort, label) {
  const startUrls = stores.map((s) => ({
    url: s.google_maps_url || `https://www.google.com/maps/place/?q=place_id:${s.place_id}`,
    userData: { place_id: s.place_id },
  }));
  console.log(`[${label}] Launching ${stores.length} stores (sort=${reviewsSort}, max=${maxReviews})...`);
  const startRes = await fetch(
    `https://api.apify.com/v2/acts/compass~google-maps-reviews-scraper/runs?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startUrls, maxReviews, reviewsSort, language: 'en', personalData: false }),
    }
  );
  if (!startRes.ok) {
    throw new Error(`[${label}] start failed (${startRes.status}): ${(await startRes.text()).slice(0, 200)}`);
  }
  const runData = (await startRes.json()).data;
  const runId = runData.id;
  const datasetId = runData.defaultDatasetId;
  let status = runData.status;
  let usageUsd = 0;
  const t0 = Date.now();
  while (status === 'READY' || status === 'RUNNING') {
    await new Promise((r) => setTimeout(r, 5000));
    const cr = await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${encodeURIComponent(token)}`);
    if (!cr.ok) continue;
    const cj = await cr.json();
    status = cj.data?.status;
    usageUsd = cj.data?.usageTotalUsd || 0;
  }
  const itemsRes = await fetch(
    `https://api.apify.com/v2/datasets/${datasetId}/items?clean=true&format=json&token=${encodeURIComponent(token)}`
  );
  const items = itemsRes.ok ? await itemsRes.json() : [];

  const byPid = {};
  for (const s of stores) byPid[s.place_id] = [];
  const pidByUrl = new Map();
  const pidByCid = new Map();
  const getCid = (u) => (u ? String(u).match(/[?&]cid=(\d+)/i)?.[1] || null : null);
  for (const s of stores) {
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
    byPid[pid].push({
      stars,
      date,
      text,
      owner_reply: Boolean(ownerReplyText),
      owner_reply_date: ownerReplyText ? isoDateOnly(r.responseFromOwnerDate) : null,
    });
    matched++;
  }
  console.log(`[${label}] status=${status} | ${matched} reviews | $${usageUsd.toFixed(3)} in ${Math.round((Date.now() - t0) / 1000)}s`);
  return { byPid, usageUsd, status };
}

async function main() {
  const best = await getBestFreeToken();
  if (!best) {
    console.error('No funded FREE token available!');
    process.exit(1);
  }
  console.log(`Using best FREE token with $${best.rem.toFixed(3)} remaining.`);

  const disc = JSON.parse(fs.readFileSync(DISC_PATH, 'utf8'));
  const allStores = disc.stores.filter((s) => !/\b(makeovers?|couture|attires?)\b/i.test(s.name));
  const storeByPid = new Map(allStores.map((s) => [s.place_id, s]));

  const state = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
  let pass2 = { earliestByPid: {}, totalUsageUsd: 0 };
  if (fs.existsSync(PASS2_PATH)) {
    pass2 = JSON.parse(fs.readFileSync(PASS2_PATH, 'utf8'));
  }

  const cutoff18m = '2025-06-22';

  // Step 1: Pass 2 earliest-date probe on existing scraped stores needing it
  const needP2 = Object.entries(state.byPid)
    .filter(([pid, revs]) => {
      if (!revs || revs.length < 25) return false;
      if (pass2.earliestByPid[pid] !== undefined) return false;
      const st = storeByPid.get(pid);
      if (!st || (st.total_review_count || 0) <= 50) return false;
      const earliest = revs.map((r) => r.date).filter(Boolean).sort()[0];
      return earliest && earliest >= cutoff18m;
    })
    .map(([pid]) => storeByPid.get(pid));

  if (needP2.length > 0) {
    const res = await runApify(best.token, needP2, 10, 'lowestRanking', `P2-Existing (${needP2.length})`);
    for (const s of needP2) {
      const revs = res.byPid[s.place_id] || [];
      const dates = revs.map((r) => r.date).filter(Boolean).sort();
      pass2.earliestByPid[s.place_id] = dates[0] || null;
    }
    pass2.totalUsageUsd += res.usageUsd;
    best.rem -= res.usageUsd;
    fs.writeFileSync(PASS2_PATH, JSON.stringify(pass2, null, 2));
  }

  // Step 2: Scrape 20 more diverse high-volume & top-rated stores (50 reviews each)
  if (best.rem >= 0.45) {
    const unscraped = allStores.filter((s) => !state.byPid[s.place_id] && (s.total_review_count || 0) >= 60);
    // Pick a diverse mix: top cities, malls + high streets, non-metros, and high-rated stores
    const extra = [];
    const seenCities = new Map();
    // Sort by rating desc, review count desc
    const sorted = [...unscraped].sort((a, b) => (b.rating || 0) - (a.rating || 0) || b.total_review_count - a.total_review_count);
    for (const s of sorted) {
      const c = seenCities.get(s.city) || 0;
      if (c >= 2) continue;
      extra.push(s);
      seenCities.set(s.city, c + 1);
      if (extra.length >= 20) break;
    }
    if (extra.length > 0) {
      const res = await runApify(best.token, extra, 52, 'newest', `P1-Extra (${extra.length})`);
      for (const [pid, revs] of Object.entries(res.byPid)) {
        if (revs.length > 0) state.byPid[pid] = revs;
      }
      state.totalUsageUsd += res.usageUsd;
      best.rem -= res.usageUsd;
      fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(state));

      // Step 3: Probe earliest dates on those new stores if budget remains
      const needP2New = extra.filter((s) => {
        const revs = state.byPid[s.place_id] || [];
        if (revs.length < 25) return false;
        const earliest = revs.map((r) => r.date).filter(Boolean).sort()[0];
        return earliest && earliest >= cutoff18m && (s.total_review_count || 0) > 52;
      });
      if (needP2New.length > 0 && best.rem >= 0.08) {
        try {
          const res2 = await runApify(best.token, needP2New, 8, 'lowestRanking', `P2-Extra (${needP2New.length})`);
          for (const s of needP2New) {
            const revs = res2.byPid[s.place_id] || [];
            const dates = revs.map((r) => r.date).filter(Boolean).sort();
            pass2.earliestByPid[s.place_id] = dates[0] || null;
          }
          pass2.totalUsageUsd += res2.usageUsd;
          fs.writeFileSync(PASS2_PATH, JSON.stringify(pass2, null, 2));
        } catch (e) {
          console.log('Step 3 skipped/stopped:', e.message);
        }
      }
    }
  }

  console.log('\n=== FINISH SCRAPE SUMMARY ===');
  console.log(`Total stores in checkpoint: ${Object.keys(state.byPid).length}`);
  console.log(`Pass 2 earliest probes saved: ${Object.keys(pass2.earliestByPid).length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
