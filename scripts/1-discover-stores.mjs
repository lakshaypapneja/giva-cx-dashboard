#!/usr/bin/env node
/**
 * 1-discover-stores.mjs
 * Discovers GIVA jewellery retail stores across India using Google Places API (New),
 * searching "GIVA" and "GIVA jewellery" across Indian metros, Tier-1, Tier-2, and Tier-3 cities.
 * Deduplicates by place_id, drops permanently closed and non-retail listings, and classifies
 * mall vs high street and metro vs non-metro.
 *
 * Usage:
 *   node --env-file=.env scripts/1-discover-stores.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
fs.mkdirSync(RAW_DIR, { recursive: true });

const GOOGLE_KEY = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
if (!GOOGLE_KEY) {
  console.error('Missing GOOGLE_PLACES_API_KEY in .env');
  process.exit(1);
}

// Metro sub-zones (queried with both "GIVA" and "GIVA jewellery")
const METRO_ZONES = [
  // Delhi NCR
  'New Delhi', 'South Delhi', 'North Delhi', 'West Delhi', 'East Delhi', 'Central Delhi',
  'Saket Delhi', 'Dwarka Delhi', 'Rohini Delhi', 'Vasant Kunj Delhi', 'Rajouri Garden Delhi', 'Lajpat Nagar Delhi',
  'Gurugram', 'DLF Cyber City Gurugram', 'Sohna Road Gurugram',
  'Noida', 'Greater Noida', 'Ghaziabad', 'Indirapuram Ghaziabad', 'Faridabad',
  // Mumbai MMR
  'Mumbai', 'South Mumbai', 'Bandra Mumbai', 'Andheri Mumbai', 'Malad Mumbai', 'Borivali Mumbai',
  'Powai Mumbai', 'Ghatkopar Mumbai', 'Lower Parel Mumbai', 'Juhu Mumbai', 'Chembur Mumbai',
  'Thane', 'Navi Mumbai', 'Vashi Navi Mumbai', 'Seawoods Navi Mumbai', 'Kalyan', 'Vasai Virar',
  // Bengaluru
  'Bengaluru', 'Indiranagar Bengaluru', 'Koramangala Bengaluru', 'Whitefield Bengaluru',
  'Jayanagar Bengaluru', 'Malleshwaram Bengaluru', 'HSR Layout Bengaluru', 'Electronic City Bengaluru',
  'Yelahanka Bengaluru', 'Hebbal Bengaluru', 'JP Nagar Bengaluru', 'Marathahalli Bengaluru',
  // Hyderabad
  'Hyderabad', 'Banjara Hills Hyderabad', 'Jubilee Hills Hyderabad', 'Gachibowli Hyderabad',
  'Madhapur Hyderabad', 'Kukatpally Hyderabad', 'Secunderabad', 'Miyapur Hyderabad', 'Kompally Hyderabad',
  // Chennai
  'Chennai', 'T Nagar Chennai', 'Velachery Chennai', 'Anna Nagar Chennai', 'OMR Chennai', 'Adyar Chennai', 'Tambaram Chennai',
  // Kolkata
  'Kolkata', 'Salt Lake Kolkata', 'New Town Kolkata', 'South Kolkata', 'Park Street Kolkata', 'Howrah',
  // Pune
  'Pune', 'Koregaon Park Pune', 'Wakad Pune', 'Baner Pune', 'Viman Nagar Pune', 'Kothrud Pune', 'Hadapsar Pune', 'Pimpri Chinchwad',
  // Ahmedabad
  'Ahmedabad', 'SG Highway Ahmedabad', 'Satellite Ahmedabad', 'Navrangpura Ahmedabad', 'Gandhinagar',
];

// Tier-2 / Tier-3 / regional cities across India
const OTHER_CITIES = [
  // Maharashtra & Goa
  'Nagpur', 'Nashik', 'Aurangabad', 'Chhatrapati Sambhajinagar', 'Kolhapur', 'Solapur', 'Amravati', 'Sangli', 'Jalgaon',
  'Goa', 'Panaji', 'Margao',
  // Karnataka
  'Mysuru', 'Mangaluru', 'Hubballi', 'Belagavi', 'Shivamogga', 'Davangere', 'Udupi', 'Tumakuru',
  // Telangana & Andhra Pradesh
  'Warangal', 'Visakhapatnam', 'Vijayawada', 'Tirupati', 'Guntur', 'Nellore', 'Kakinada', 'Rajahmundry', 'Kurnool',
  // Tamil Nadu & Puducherry
  'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Vellore', 'Erode', 'Tiruppur', 'Thoothukudi', 'Puducherry',
  // Kerala
  'Kochi', 'Thiruvananthapuram', 'Kozhikode', 'Thrissur', 'Kottayam', 'Kannur', 'Kollam', 'Palakkad',
  // Gujarat
  'Surat', 'Vadodara', 'Rajkot', 'Bhavnagar', 'Jamnagar', 'Anand', 'Vapi', 'Navsari', 'Bharuch', 'Junagadh', 'Mehsana',
  // Rajasthan
  'Jaipur', 'Jodhpur', 'Udaipur', 'Kota', 'Ajmer', 'Bikaner', 'Alwar', 'Bhilwara', 'Sikar',
  // Uttar Pradesh
  'Lucknow', 'Kanpur', 'Agra', 'Varanasi', 'Prayagraj', 'Meerut', 'Bareilly', 'Aligarh', 'Moradabad', 'Gorakhpur', 'Jhansi', 'Mathura', 'Saharanpur', 'Ayodhya',
  // Punjab, Haryana, Chandigarh, HP, J&K, Uttarakhand
  'Chandigarh', 'Mohali', 'Panchkula', 'Zirakpur', 'Ludhiana', 'Amritsar', 'Jalandhar', 'Patiala', 'Bathinda', 'Pathankot',
  'Panipat', 'Karnal', 'Ambala', 'Rohtak', 'Hisar', 'Sonipat', 'Kurukshetra', 'Yamunanagar', 'Rewari',
  'Dehradun', 'Haridwar', 'Haldwani', 'Roorkee', 'Rishikesh', 'Shimla', 'Solan', 'Jammu', 'Srinagar',
  // West Bengal, Odisha, Bihar, Jharkhand
  'Siliguri', 'Durgapur', 'Asansol', 'Kharagpur', 'Bardhaman',
  'Bhubaneswar', 'Cuttack', 'Rourkela', 'Puri', 'Sambalpur',
  'Patna', 'Gaya', 'Muzaffarpur', 'Bhagalpur', 'Purnia',
  'Ranchi', 'Jamshedpur', 'Dhanbad', 'Bokaro',
  // Madhya Pradesh & Chhattisgarh
  'Indore', 'Bhopal', 'Gwalior', 'Jabalpur', 'Ujjain', 'Sagar', 'Ratlam', 'Rewa',
  'Raipur', 'Bilaspur', 'Bhilai', 'Durg', 'Korba',
  // Northeast
  'Guwahati', 'Shillong', 'Agartala', 'Imphal', 'Dibrugarh', 'Silchar', 'Aizawl', 'Dimapur', 'Itanagar', 'Gangtok',
];

const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.businessStatus',
  'places.googleMapsUri',
  'places.types',
  'places.primaryType',
  'nextPageToken',
].join(',');

async function fetchWithRetry(url, opts, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 800 * (i + 1)));
        continue;
      }
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
}

async function searchAllPages(textQuery) {
  const all = [];
  let pageToken = null;
  for (let page = 0; page < 3; page++) {
    const body = {
      textQuery,
      maxResultCount: 20,
      languageCode: 'en',
      regionCode: 'IN',
    };
    if (pageToken) body.pageToken = pageToken;
    const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    if (!res || !res.ok) break;
    const json = await res.json();
    if (Array.isArray(json.places)) all.push(...json.places);
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
    await new Promise((r) => setTimeout(r, 350));
  }
  return all;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function extractAddressParts(components = []) {
  const get = (types) => {
    const c = components.find((x) => types.some((t) => (x.types || []).includes(t)));
    return c ? (c.longText || c.shortText || '') : '';
  };
  const country = get(['country']);
  const state = get(['administrative_area_level_1']);
  const city =
    get(['locality']) ||
    get(['administrative_area_level_3']) ||
    get(['administrative_area_level_2']) ||
    get(['sublocality_level_1']);
  return { country, state, city };
}

function normalizeCity(city, state, address) {
  let c = (city || '').trim();
  const hay = `${c} ${address || ''}`.toLowerCase();
  if (/bangalore|bengaluru/i.test(c)) c = 'Bengaluru';
  else if (/gurgaon|gurugram/i.test(c)) c = 'Gurugram';
  else if (/^delhi$|^new delhi$/i.test(c)) c = 'New Delhi';
  else if (/calcutta|kolkata|bidhannagar|rajarhat|new town/i.test(c) && /west bengal/i.test(state || '')) c = 'Kolkata';
  else if (/bombay|^mumbai$/i.test(c)) c = 'Mumbai';
  else if (/navi mumbai/i.test(hay) && (!c || /^mumbai$/i.test(c) || /thane/i.test(c))) c = 'Navi Mumbai';
  else if (/mysore|mysuru/i.test(c)) c = 'Mysuru';
  else if (/mangalore|mangaluru/i.test(c)) c = 'Mangaluru';
  else if (/trivandrum|thiruvananthapuram/i.test(c)) c = 'Thiruvananthapuram';
  else if (/cochin|kochi|ernakulam/i.test(c)) c = 'Kochi';
  else if (/secunderabad/i.test(c)) c = 'Hyderabad';
  else if (/pimpri-?chinchwad/i.test(c)) c = 'Pune';
  else if (/greater noida/i.test(c)) c = 'Greater Noida';
  else if (/allahabad|prayagraj/i.test(c)) c = 'Prayagraj';
  else if (/aurangabad|chhatrapati sambhajinagar/i.test(c)) c = 'Chhatrapati Sambhajinagar';
  else if (/hubli|hubballi/i.test(c)) c = 'Hubballi';
  else if (/belgaum|belagavi/i.test(c)) c = 'Belagavi';
  else if (/vizag|visakhapatnam/i.test(c)) c = 'Visakhapatnam';
  else if (/trichy|tiruchirappalli/i.test(c)) c = 'Tiruchirappalli';
  else if (/pondicherry|puducherry/i.test(c)) c = 'Puducherry';
  else if (/calicut|kozhikode/i.test(c)) c = 'Kozhikode';
  else if (/baroda|vadodara/i.test(c)) c = 'Vadodara';
  else if (/sahibzada ajit singh nagar|s\.a\.s\. nagar|mohali/i.test(c)) c = 'Mohali';
  else if (!c && /delhi/i.test(state || '')) c = 'New Delhi';
  return c || 'Unknown';
}

const METRO_CITIES = new Set([
  'New Delhi', 'Gurugram', 'Noida', 'Greater Noida', 'Ghaziabad', 'Faridabad',
  'Mumbai', 'Navi Mumbai', 'Thane', 'Kalyan', 'Vasai-Virar', 'Mira Bhayandar',
  'Bengaluru', 'Hyderabad', 'Chennai', 'Kolkata', 'Howrah', 'Pune', 'Ahmedabad', 'Gandhinagar',
]);

function isMetroCity(city, state) {
  if (METRO_CITIES.has(city)) return true;
  if (/^delhi$/i.test(state || '')) return true;
  return false;
}

const MALL_REGEX = new RegExp(
  [
    '\\bmall\\b', 'shopping\\s*cent(?:re|er)', 'shopping\\s*complex', '\\bkiosk\\b',
    '\\bphoenix\\b', '\\bpalladium\\b', '\\binorbit\\b', '\\borion\\b', '\\bforum\\b',
    '\\blulu\\b', '\\bambience\\b', '\\bpacific\\b', '\\binfiniti\\b', '\\bviviana\\b',
    '\\boberoi\\b', '\\bquest\\b', '\\bacropolis\\b', '\\bnexus\\b', '\\belante\\b',
    '\\bvegas\\b', '\\bpalassio\\b', '\\bcitywalk\\b', 'select\\s*city', '\\bpromenade\\b',
    'dlf\\s*(?:avenue|mall|cyber)', '\\bcyberhub\\b', '\\bgalleria\\b', 'south\\s*city',
    '\\bmantri\\b', '\\bgaruda\\b', 'vega\\s*city', 'royal\\s*meenakshi', 'express\\s*avenue',
    '\\bvr\\s*(?:chennai|bengaluru|surat|punjab|nagpur)\\b', 'sarath\\s*city', 'gvk\\s*one',
    '\\bamanora\\b', '\\bseasons\\b', '\\bwestend\\b', '\\btrilium\\b', 'db\\s*city',
    '\\bc21\\b', 'treasure\\s*island', 'world\\s*trade\\s*park', '\\bairport\\b',
    '\\bterminal\\b', '\\bseawoods\\b', 'r\\s*city', '\\bkorum\\b', '\\bgrowel\\b',
    'jio\\s*world', '\\bworldmark\\b', 'gaur\\s*city', '\\blogix\\b', '\\bshipra\\b',
    'mani\\s*square', 'city\\s*cent(?:re|er)', '\\besplanade\\b', '\\bprozone\\b',
    '\\bhilite\\b', '\\bbrookefields\\b', '\\balphaone\\b', '\\bmagneto\\b',
    '\\bpavilion\\b', 'fun\\s*republic', 'wave\\s*mall', 'crown\\s*interiorz',
    '\\bairia\\b', '\\batrium\\b', 'hypercity', 'metro\\s*station', 'central\\s*plaza',
    '\\bshoppers\\s*stop\\b', '\\blifestyle\\b', 'spectrum\\s*metro', 'gulshan\\s*one',
    'advant\\s*navis', 'elan\\s*miracle', 'm3m\\s*ifc', 'good\\s*earth', 'unity\\s*one',
    'unity\\s*group', 'o2\\s*mall', 'spencer\\s*plaza', 'marina\\s*mall', 'ampaa?\\s*sky',
    'lake\\s*mall', 'avani\\s*riverside', 'diamond\\s*plaza', 'star\\s*mall', 'cross\\s*river',
    'z\\s*square', 'emerald\\s*mall', 'lulu\\s*hypermarket', 'oberon', 'centre\\s*square',
    'sobh[ae]\\s*city', 'fiza\\s*by\\s*nexus', 'shantiniketan', 'gopalan', 'bhartiya\\s*mall',
    'este?em\\s*mall', 'elements\\s*mall', 'central\\s*mall', 'rcity', 'kopa\\s*mall',
    'kumar\\s*pacific', 'tribeca', 'millennium\\s*mall', 'arved\\s*transcube', 'ahmedabad\\s*one',
    'himalaya\\s*mall', 'iscon\\s*mega', 'crystal\\s*palm', 'pink\\s*square', 'gt\\s*central',
    'triton\\s*mall', 'milan\\s*mall', 'p&m\\s*mall', 'p\\s*&\\s*m\\s*hi-?tech', 'utkal\\s*galleria',
    'dn\\s*regalia', 'patna\\s*one', 'city\\s*life', 'bharat\\s*mall', 'mall\\s*of\\s*(?:india|asia|millennium|dehradun|ranchi|travancore|jaipur|amritsar)',
  ].join('|'),
  'i'
);

function classifyFormat(name, address, types = []) {
  const hay = `${name} ${address}`;
  if ((types || []).includes('shopping_mall') || MALL_REGEX.test(hay)) {
    return 'mall';
  }
  return 'high_street';
}

function classifyListing(place) {
  const name = (place.displayName?.text || '').trim();
  const addr = (place.formattedAddress || '').trim();
  const status = place.businessStatus || 'OPERATIONAL';
  const { country, state, city } = extractAddressParts(place.addressComponents);

  if (status === 'CLOSED_PERMANENTLY') {
    return { keep: false, reason: 'permanently_closed' };
  }
  if (country && country.toLowerCase() !== 'india') {
    return { keep: false, reason: `outside_india:${country}` };
  }
  if (!country && !/\bindia\b/i.test(addr)) {
    return { keep: false, reason: 'no_india_in_address' };
  }

  // Must be GIVA brand (exact word boundary "giva")
  if (!/\bgiva\b/i.test(name)) {
    return { keep: false, reason: 'not_giva_brand' };
  }

  // Exclude non-retail offices / warehouses / unrelated entities
  const excludePatterns = [
    /\bhead\s*office\b/i,
    /\bcorporate\s*office\b/i,
    /\bregistered\s*office\b/i,
    /\bwarehouse\b/i,
    /\bfulfil?lment\b/i,
    /\bdistribution\s*cent(?:re|er)\b/i,
    /\bfactory\b/i,
    /\bmanufacturing\b/i,
    /\boffice\b/i,
    /\bhospital\b/i,
    /\bclinic\b/i,
    /\bhotel\b/i,
    /\bresort\b/i,
    /\brestaurant\b/i,
    /\bcafe\b/i,
    /\bsalon\b/i,
    /\bspa\b/i,
    /\bacademy\b/i,
    /\bschool\b/i,
    /\bpharmacy\b/i,
    /\bdiagnostic/i,
    /\btravels?\b/i,
    /\boptical/i,
    /\bgivaudan\b/i,
    /\bmakeovers?\b/i,
    /\bcouture\b/i,
    /\battires?\b/i,
  ];
  for (const rx of excludePatterns) {
    if (rx.test(name)) {
      return { keep: false, reason: `excluded_pattern:${rx.source}` };
    }
  }

  // Check primaryType if clearly unrelated (e.g., restaurant, doctor, lodging)
  const badTypes = new Set(['restaurant', 'cafe', 'hotel', 'lodging', 'hospital', 'doctor', 'school', 'beauty_salon', 'spa', 'car_repair']);
  if (place.primaryType && badTypes.has(place.primaryType) && !/jewel|silver|gold|diamond|store|flagship/i.test(name)) {
    return { keep: false, reason: `unrelated_type:${place.primaryType}` };
  }

  const normCity = normalizeCity(city, state, addr);
  return {
    keep: true,
    store: {
      place_id: place.id,
      name,
      address: addr,
      city: normCity,
      state: state || 'Unknown',
      metro: isMetroCity(normCity, state),
      lat: place.location?.latitude ?? null,
      lng: place.location?.longitude ?? null,
      format: classifyFormat(name, addr, place.types),
      rating: typeof place.rating === 'number' ? place.rating : null,
      total_review_count: typeof place.userRatingCount === 'number' ? place.userRatingCount : 0,
      business_status: status,
      google_maps_url: place.googleMapsUri || `https://www.google.com/maps/place/?q=place_id:${place.id}`,
      primary_type: place.primaryType || null,
    },
  };
}

async function main() {
  const queries = [];
  // For metro zones, search both "GIVA jewellery" and "GIVA store" / "GIVA"
  for (const loc of METRO_ZONES) {
    queries.push(`GIVA jewellery ${loc}`);
    queries.push(`GIVA ${loc}`);
  }
  for (const loc of OTHER_CITIES) {
    queries.push(`GIVA jewellery ${loc}`);
  }

  console.log(`Running ${queries.length} Google Places Text Search queries across India...`);
  const seen = new Map();
  let done = 0;

  await runPool(queries, 8, async (q) => {
    try {
      const places = await searchAllPages(q);
      for (const p of places) {
        if (p?.id && !seen.has(p.id)) {
          seen.set(p.id, p);
        }
      }
    } catch (e) {
      console.error(`  Query failed "${q}": ${e.message}`);
    }
    done++;
    if (done % 40 === 0 || done === queries.length) {
      console.log(`  Progress: ${done}/${queries.length} queries | ${seen.size} unique raw places`);
    }
  });

  const kept = [];
  const dropped = {};
  const droppedSamples = [];

  for (const place of seen.values()) {
    const res = classifyListing(place);
    if (res.keep) {
      kept.push(res.store);
    } else {
      dropped[res.reason] = (dropped[res.reason] || 0) + 1;
      if (res.reason === 'permanently_closed' || /\bgiva\b/i.test(place.displayName?.text || '')) {
        droppedSamples.push({ name: place.displayName?.text, reason: res.reason, address: place.formattedAddress });
      }
    }
  }

  kept.sort((a, b) => (b.total_review_count || 0) - (a.total_review_count || 0));

  const metroCount = kept.filter((s) => s.metro).length;
  const mallCount = kept.filter((s) => s.format === 'mall').length;
  const cities = new Set(kept.map((s) => s.city));
  const states = new Set(kept.map((s) => s.state));

  const out = {
    discovered_at: new Date().toISOString(),
    queries_run: queries.length,
    raw_unique_places: seen.size,
    kept_count: kept.length,
    metro_count: metroCount,
    non_metro_count: kept.length - metroCount,
    mall_count: mallCount,
    high_street_count: kept.length - mallCount,
    cities_count: cities.size,
    states_count: states.size,
    dropped_summary: dropped,
    dropped_giva_samples: droppedSamples,
    stores: kept,
  };

  const outPath = path.join(RAW_DIR, 'discovered-stores.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  console.log('\n=== DISCOVERY SUMMARY ===');
  console.log(`Raw unique places:  ${seen.size}`);
  console.log(`Kept GIVA stores:   ${kept.length}`);
  console.log(`Metro / Non-Metro:  ${metroCount} (${((metroCount / Math.max(1, kept.length)) * 100).toFixed(1)}%) / ${kept.length - metroCount}`);
  console.log(`Mall / High Street: ${mallCount} (${((mallCount / Math.max(1, kept.length)) * 100).toFixed(1)}%) / ${kept.length - mallCount}`);
  console.log(`Cities / States:    ${cities.size} / ${states.size}`);
  console.log(`Dropped summary:`, dropped);
  console.log(`Saved to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
