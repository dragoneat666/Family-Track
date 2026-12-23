import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { getSettings } from './db.js';
import { httpError } from './auth.js';
import { logEvent } from './log.js';

// The weather at home, for kids' My Day and My Week: Open-Meteo (free, no
// key, no account). A grown-up picks the place once (Settings -> Weather);
// it stays in the database, never in the code. The server asks Open-Meteo
// at most every half hour and keeps the last answer (also on disk, so it
// still has one after a restart or with no internet), and every phone and
// tablet gets it from here.

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const FRESH_MS = 30 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000; // after a failed try, wait this long before the next
const DAYS = 8;
const HOURS = 36;
const cacheFile = () => path.join(DATA_DIR, 'weather.json');

let cache = null; // { key, at, data }
let lastTry = 0;
let pending = null;

function readDisk() {
  try { return JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { return null; }
}

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json', 'User-Agent': 'FamilyTrack/1 (self-hosted family app)' } });
  if (!r.ok) throw new Error(`weather service answered ${r.status}`);
  return r.json();
}

const round = (n) => (n == null || Number.isNaN(n) ? null : Math.round(n));

// Open-Meteo's answer, cut down to what the app shows.
export function shape(raw, place, units) {
  const d = raw.daily || {};
  const days = (d.time || []).map((day, i) => ({
    day,
    code: d.weather_code?.[i] ?? null,
    hi: round(d.temperature_2m_max?.[i]),
    lo: round(d.temperature_2m_min?.[i]),
    rain: d.precipitation_probability_max?.[i] ?? null,
    sunrise: d.sunrise?.[i]?.slice(11, 16) || null,
    sunset: d.sunset?.[i]?.slice(11, 16) || null
  }));
  const h = raw.hourly || {};
  // From the start of the current hour on (times are the place's own clock).
  const nowHour = (raw.current?.time || '').slice(0, 13);
  const start = Math.max(0, (h.time || []).findIndex((t) => t.slice(0, 13) >= nowHour));
  const hours = (h.time || []).slice(start, start + HOURS).map((at, j) => {
    const i = start + j;
    return { at, code: h.weather_code?.[i] ?? null, temp: round(h.temperature_2m?.[i]), rain: h.precipitation_probability?.[i] ?? null };
  });
  const c = raw.current || {};
  return {
    place: place.name,
    units,
    now: c.time ? { at: c.time, temp: round(c.temperature_2m), code: c.weather_code ?? null, day: c.is_day !== 0 } : null,
    days,
    hours
  };
}

async function fetchWeather(place, units) {
  const q = new URLSearchParams({
    latitude: String(place.lat),
    longitude: String(place.lon),
    current: 'temperature_2m,weather_code,is_day',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    temperature_unit: units === 'C' ? 'celsius' : 'fahrenheit',
    timezone: 'auto',
    forecast_days: String(DAYS)
  });
  return shape(await getJson(`${FORECAST}?${q}`), place, units);
}

// The weather for the place a grown-up picked: { off: true } with no place,
// else { place, units, now, days, hours, at, stale }. stale: the last answer
// we have, because the weather service couldn't be reached.
export async function getWeather() {
  const { weatherPlace: place, weatherUnits } = getSettings();
  const units = weatherUnits === 'C' ? 'C' : 'F';
  if (!place) return { off: true };
  const key = `${place.lat},${place.lon},${units}`;
  if (!cache) cache = readDisk();
  const have = cache?.key === key ? cache : null;
  if (have && Date.now() - have.at < FRESH_MS) return { ...have.data, at: have.at, stale: false };
  if (have && Date.now() - lastTry < RETRY_MS) return { ...have.data, at: have.at, stale: true };
  if (!pending) {
    lastTry = Date.now();
    pending = fetchWeather(place, units).then((data) => {
      cache = { key, at: Date.now(), data };
      try { fs.writeFileSync(cacheFile(), JSON.stringify(cache)); } catch { /* fine: kept in memory */ }
      return cache;
    }).finally(() => { pending = null; });
  }
  try {
    const got = await pending;
    if (got.key !== key) return getWeather();
    return { ...got.data, at: got.at, stale: false };
  } catch (e) {
    logEvent('weather fetch failed', { error: e.message });
    if (have) return { ...have.data, at: have.at, stale: true };
    throw httpError(503, "Couldn't get the weather right now");
  }
}

// Places matching a name or a ZIP / postal code, for a grown-up to pick from.
export async function findPlaces(text) {
  const name = String(text || '').trim().slice(0, 80);
  if (name.length < 2) return [];
  const q = new URLSearchParams({ name, count: '8', language: 'en', format: 'json' });
  let raw;
  try {
    raw = await getJson(`${GEOCODE}?${q}`);
  } catch (e) {
    logEvent('weather place search failed', { error: e.message });
    throw httpError(503, "Couldn't reach the weather service");
  }
  return (raw.results || []).map((r) => ({
    name: [r.name, r.admin1, r.country_code === 'US' ? null : r.country].filter(Boolean).join(', '),
    // About a kilometre is close enough for the weather.
    lat: Math.round(r.latitude * 100) / 100,
    lon: Math.round(r.longitude * 100) / 100
  }));
}

// A place from a grown-up, checked: { name, lat, lon } or null (no weather).
export function cleanPlace(p) {
  if (p === null) return null;
  if (!p || typeof p !== 'object') return undefined;
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  const name = String(p.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { name, lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
}
