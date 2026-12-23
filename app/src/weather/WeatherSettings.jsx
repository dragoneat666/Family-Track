import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Settings -> Weather (grown-ups): where home is, for the weather on the
// kids' My Day and My Week, and °F or °C. The place is looked up by name or
// ZIP code; only the town and a rounded spot are kept, on the server.
export default function WeatherSettings() {
  const [settings, setSettings] = useState(null);
  const [text, setText] = useState('');
  const [places, setPlaces] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api.get('/api/settings').then(setSettings).catch(() => {}); }, []);

  async function save(patch) {
    setBusy(true);
    setError('');
    try {
      setSettings(await api.put('/api/parent/settings', patch));
      setPlaces(null);
      setText('');
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  async function search(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setPlaces((await api.get(`/api/parent/weather/places?q=${encodeURIComponent(text.trim())}`)).places);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  if (!settings) return null;
  const place = settings.weatherPlace;
  return (
    <div className="card stack">
      <h3>🌤️ Weather</h3>
      <p className="muted small">Shown on the kids' My Day and My Week, with what to wear.</p>
      {place
        ? <div className="row wrap"><span className="grow">📍 <b>{place.name}</b></span><button className="btn" disabled={busy} onClick={() => save({ weatherPlace: null })}>Turn off</button></div>
        : <p className="muted">No place yet: pick one to turn the weather on.</p>}
      <form className="row" onSubmit={search}>
        <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={place ? 'Change: town or ZIP code' : 'Town or ZIP code'} />
        <button className="btn" disabled={busy || text.trim().length < 2}>Find</button>
      </form>
      {places && !places.length && <p className="muted small">Nothing found. Try the town's name, or add the state.</p>}
      {places?.length > 0 && (
        <div className="stack weather-places">
          {places.map((p) => (
            <button key={`${p.lat},${p.lon},${p.name}`} className="btn" disabled={busy} onClick={() => save({ weatherPlace: p })}>📍 {p.name}</button>
          ))}
        </div>
      )}
      <div className="row">
        <span className="muted">Temperatures in</span>
        {['F', 'C'].map((u) => (
          <button key={u} className={`btn${settings.weatherUnits === u ? ' primary' : ''}`} disabled={busy} onClick={() => save({ weatherUnits: u })}>°{u}</button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
