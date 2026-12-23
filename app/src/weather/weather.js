import { useEffect, useState } from 'react';
import { api } from '../api.js';

// The weather at home (server/src/weather.js), for kids' My Day and My
// Week. The last answer is kept on the device, so it still shows with no
// server. { off: true }: no grown-up has picked a place yet.

const REFRESH_MS = 30 * 60 * 1000;
const keyFor = () => `ft.weather.${api.serverUrl}`;
const read = () => { try { return JSON.parse(localStorage.getItem(keyFor())); } catch { return null; } };

export function useWeather() {
  const [data, setData] = useState(read);
  useEffect(() => {
    let gone = false;
    async function load() {
      try {
        const w = await api.get('/api/weather', { timeout: 12000 });
        try { localStorage.setItem(keyFor(), JSON.stringify(w)); } catch { /* fine */ }
        if (!gone) setData(w);
      } catch { /* no server or no weather right now: what's kept */ }
    }
    load();
    const tick = setInterval(load, REFRESH_MS);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return data?.off ? null : data;
}

// WMO weather codes (what Open-Meteo sends) as a picture and a word.
export function looks(code, day = true) {
  if (code == null) return { emoji: '🌡️', word: '' };
  if (code === 0) return { emoji: day ? '☀️' : '🌙', word: 'Clear' };
  if (code === 1) return { emoji: day ? '🌤️' : '🌙', word: 'Mostly clear' };
  if (code === 2) return { emoji: '⛅', word: 'Partly cloudy' };
  if (code === 3) return { emoji: '☁️', word: 'Cloudy' };
  if (code === 45 || code === 48) return { emoji: '🌫️', word: 'Foggy' };
  if (code >= 51 && code <= 57) return { emoji: '🌦️', word: 'Drizzle' };
  if (code === 66 || code === 67) return { emoji: '🧊', word: 'Freezing rain' };
  if (code >= 61 && code <= 65) return { emoji: '🌧️', word: code === 65 ? 'Heavy rain' : 'Rain' };
  if (code >= 71 && code <= 77) return { emoji: '🌨️', word: code === 75 ? 'Heavy snow' : 'Snow' };
  if (code >= 80 && code <= 82) return { emoji: '🌦️', word: 'Rain showers' };
  if (code === 85 || code === 86) return { emoji: '🌨️', word: 'Snow showers' };
  if (code >= 95) return { emoji: '⛈️', word: 'Thunderstorms' };
  return { emoji: '🌡️', word: '' };
}

const isSnow = (c) => (c >= 71 && c <= 77) || c === 85 || c === 86;
const isRain = (c) => (c >= 51 && c <= 67) || (c >= 80 && c <= 82);
const isStorm = (c) => c >= 95;

const hourText = (at) => {
  const h = Number(at.slice(11, 13));
  return h === 0 ? 'midnight' : h === 12 ? 'noon' : h < 12 ? `${h} AM` : `${h - 12} PM`;
};

// What to wear or bring, in a kid's words, for one day's forecast. hours:
// that day's hours still to come (for when the rain starts); label: ' today',
// ' tomorrow' or '' (My Week).
export function kidTip(day, hours, units, label = ' today') {
  if (!day) return null;
  const f = (t) => (units === 'C' ? t * 9 / 5 + 32 : t); // the rules are in °F
  const hi = f(day.hi ?? 60);
  const wet = (hours || []).find((h) => (h.rain ?? 0) >= 50 || isRain(h.code) || isSnow(h.code) || isStorm(h.code));
  const when = wet && hours.indexOf(wet) > 1 ? ` after ${hourText(wet.at)}` : '';
  if (isStorm(day.code)) return `⛈️ Storms${when || label}: stay inside when it thunders`;
  if (isSnow(day.code)) return `❄️ Snow${when || label}! Wear boots, a hat and mittens`;
  if (isRain(day.code) || (day.rain ?? 0) >= 50) return `☔ Rain${when || label}: bring a raincoat`;
  if (hi <= 32) return `🥶 Freezing${label}: hat, gloves and a warm coat`;
  if (hi <= 50) return `🧥 Cold${label}: wear a warm coat`;
  if (hi <= 65) return `🧥 Cool${label}: bring a jacket`;
  if (hi >= 90) return `🥵 Hot${label}: drink lots of water`;
  if (hi >= 78 && day.code <= 1) return '😎 Warm and sunny: sunscreen if you play outside';
  return null;
}

// The hours of the forecast on one day (YYYY-MM-DD).
export const hoursOn = (w, day) => (w?.hours || []).filter((h) => h.at.startsWith(day));
export const dayOf = (w, day) => (w?.days || []).find((d) => d.day === day) || null;
