import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, today } from './config.js';

// The server's log: one line per thing worth knowing later (a brush, credits
// earned or spent, a big download, a sign-in, an error, any change someone
// made), in the server's output (docker logs) and in data/logs/<date>.log,
// which outlives a new server version (docker logs don't). Kept 60 days.
// Ids only, never names: kid=3 is profile 3, device=5 is Settings → Devices'
// device 5. Nothing a kid or grown-up typed goes in.

const DIR = path.join(DATA_DIR, 'logs');
const KEEP_DAYS = 60;
let pruned = '';

const p2 = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${today()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function prune(day) {
  if (pruned === day) return;
  pruned = day;
  try {
    const files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort();
    for (const old of files.slice(0, -KEEP_DAYS)) fs.rmSync(path.join(DIR, old), { force: true });
  } catch { /* no folder yet */ }
}

const value = (v) => (typeof v === 'string' && /[\s"]/.test(v) ? JSON.stringify(v) : String(v));

// logEvent('brush done', { kid: 3, brushed: '135s' }, req): req adds the
// device and account it came from.
export function logEvent(what, details = {}, req = null) {
  const all = { ...details };
  if (req?.device && all.device === undefined) all.device = req.device.id;
  if (req?.account && all.by === undefined && all.kid !== req.account.id) all.by = req.account.id;
  const parts = Object.entries(all).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${value(v)}`);
  const line = `${stamp()} ${what}${parts.length ? ` ${parts.join(' ')}` : ''}`;
  console.log(line);
  const day = today();
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(path.join(DIR, `${day}.log`), `${line}\n`);
    prune(day);
  } catch (e) {
    console.error('log file:', e.message);
  }
}

const mb = (n) => `${(n / 1048576).toFixed(1)}MB`;
const BIG = 1024 * 1024; // downloads this big get a line
const SLOW_MS = 5000;

// Express middleware: a line for every change (any request but GET), every
// big download (an avatar file the tablet didn't have kept, a song, a 3D
// file…), every slow answer and every server error. The path only, never the
// part after "?" (it can hold a sign-in token).
export function requestLog(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const where = req.originalUrl.split('?')[0];
    const size = Number(res.getHeader('content-length')) || 0;
    const longPoll = 'wait' in req.query;
    const details = { status: res.statusCode, ms };
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') logEvent(`${req.method} ${where}`, details, req);
    else if (res.statusCode >= 500) logEvent(`${req.method} ${where}`, details, req);
    else if (size >= BIG && res.statusCode === 200) logEvent(`download ${where}`, { size: mb(size), ...details }, req);
    else if (ms >= SLOW_MS && !longPoll) logEvent(`slow ${req.method} ${where}`, details, req);
  });
  next();
}
