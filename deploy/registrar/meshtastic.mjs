// Standard Meshtastic firmware, offered to the app the way Meshtastic's own web flasher does it: the same releases, models and
// files, from the same places. Passed on by this server so that visitors' browsers never contact anyone else. Nothing is stored.
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const API = process.env.MESHTASTIC_API || 'https://api.meshtastic.org';
const FILES = process.env.MESHTASTIC_FILES || 'https://release.meshtastic.org';
const FRESH = 3600_000;
const MAX = 16e6; // the largest program for these radios is a few MB
const PER_HOUR = 60; // files per visitor
const AT_ONCE = 6;

const VERSION = /^\d+\.\d+\.\d+\.[0-9a-f]{7,10}$/;
const get = (url, ms = 20_000) => fetch(url, { headers: { 'user-agent': 'node', 'accept-encoding': 'identity' }, signal: AbortSignal.timeout(ms), redirect: 'error' });
const json = async (url) => {
  const r = await get(url);
  if (!r.ok) throw new Error(`${new URL(url).pathname}: ${r.status}`);
  return r.json();
};

const boards = new Map(); // version -> the boards it was built for
async function boardsOf(version) {
  if (!boards.has(version)) boards.set(version, (await json(`${FILES}/${version}/firmware-${version}.json`)).targets.map((t) => String(t.board)));
  return boards.get(version);
}

let list = null, listAt = 0, asking = null;
async function fetchList() {
  const [{ releases }, hardware] = await Promise.all([json(`${API}/github/firmware/list`), json(`${API}/resource/deviceHardware`)]);
  // As many of each as the flasher shows.
  const wanted = [
    ...releases.stable.slice(0, 4).map((r) => ({ ...r, kind: 'stable' })),
    ...releases.alpha.filter((r) => !r.title.includes('Preview')).slice(0, 4).map((r) => ({ ...r, kind: 'alpha' })),
  ].map((r) => ({ version: r.id.replace(/^v/, ''), kind: r.kind })).filter((r) => VERSION.test(r.version));
  // Older releases have no list of boards, nor the description of each program that an update needs.
  const found = await Promise.all(wanted.map(async (r) => ({ ...r, boards: await boardsOf(r.version).catch(() => null) })));
  for (const v of boards.keys()) if (!wanted.some((r) => r.version === v)) boards.delete(v);
  return {
    releases: found.filter((r) => r.boards),
    devices: hardware.map((d) => ({ hw: d.hwModel, board: d.platformioTarget, arch: d.architecture, name: d.displayName, variant: d.variant, scheme: d.partitionScheme, softDevice: d.softDevice })),
  };
}
async function current() {
  if (list && Date.now() - listAt < FRESH) return list;
  asking ??= fetchList().then((l) => { list = l; listAt = Date.now(); }).finally(() => (asking = null));
  try {
    await asking;
  } catch (e) {
    console.error('meshtastic firmware:', e.message);
    if (!list) throw e;
    listAt = Date.now() - FRESH + 300_000; // keep offering what we have, and ask again in five minutes
  }
  return list;
}

/** Only the files an update uses, and only of the releases and boards in the list. */
export function isOffered({ releases }, version, file) {
  const r = releases.find((x) => x.version === version);
  if (!r) return false;
  if (/^(mt-[a-z0-9]+-ota|bleota(-[a-z0-9]+)?)\.bin$/.test(file)) return true;
  return r.boards.some((b) => ['mt.json', 'bin', 'uf2'].some((ext) => file === `firmware-${b}-${version}.${ext}`));
}

const visits = new Map();
let running = 0;
setInterval(() => visits.clear(), 3600_000).unref();

const answer = (res, status, body, more = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-cache', ...more });
  res.end(JSON.stringify(body));
};

/** Answers GET /api/meshtastic (the list) and /api/meshtastic/<version>/<file>. */
export async function sendMeshtastic(res, path, ip) {
  let l;
  try {
    l = await current();
  } catch {
    return answer(res, 502, { error: "Couldn't reach Meshtastic. Try again later." });
  }
  if (!path) return answer(res, 200, l);
  const [version, file, more] = path.split('/');
  if (more !== undefined || !isOffered(l, version, file)) return answer(res, 404, { error: 'Not found' });
  const n = (visits.get(ip) ?? 0) + 1;
  visits.set(ip, n);
  if (n > PER_HOUR || running >= AT_ONCE) return answer(res, 429, { error: 'Too many downloads right now. Try again later.' });
  running++;
  try {
    const r = await get(`${FILES}/${version}/${file}`, 120_000);
    const size = +(r.headers.get('content-length') ?? 0);
    if (!r.ok || size > MAX) {
      await r.body?.cancel();
      return answer(res, 502, { error: "Couldn't reach Meshtastic. Try again later." });
    }
    res.writeHead(200, {
      'content-type': file.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'cache-control': 'no-cache',
      ...(size && { 'content-length': size }),
    });
    let sent = 0;
    await pipeline(Readable.fromWeb(r.body), new Transform({
      transform(chunk, _e, done) { (sent += chunk.length) > MAX ? done(new Error('too large')) : done(null, chunk); },
    }), res);
  } catch (e) {
    console.error('meshtastic firmware:', e.message);
    if (res.headersSent) res.destroy();
    else answer(res, 502, { error: "Couldn't reach Meshtastic. Try again later." });
  } finally {
    running--;
  }
}
