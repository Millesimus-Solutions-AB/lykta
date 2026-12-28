// Lykta's gateway firmware, offered to the app. Fetched from the newest release of the lykta-firmware repository and
// kept in memory, so visitors' browsers never contact GitHub and new firmware needs no new deployment.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

const REPO = process.env.FIRMWARE_REPO || 'Millesimus-Solutions-AB/lykta-firmware';
const DIR = process.env.FIRMWARE_DIR; // a local build instead (its dist folder), for testing
const MAX = 80e6;

let files = new Map();
let current = null;

const github = (url, accept) =>
  fetch(url, {
    headers: { accept, 'user-agent': 'node' },
    signal: AbortSignal.timeout(60_000),
  }).then((r) => {
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    return r;
  });

/** Every program in the list has to be there and undamaged, or the release isn't used. That it comes from us is checked by
 * the app, against the signature (manifest.json.sig, src/lib/flash.ts), so that it doesn't have to trust this server. */
function check(found) {
  const manifest = JSON.parse(found.get('manifest.json') ?? 'null');
  if (!manifest?.images?.length) throw new Error('no list of boards');
  for (const i of manifest.images) {
    const data = found.get(i.file);
    if (!data || createHash('sha256').update(data).digest('hex') !== i.sha256) throw new Error(`${i.file} is missing or damaged`);
    if (data[0] !== 0xe9) throw new Error(`${i.file} is not a program for these radios`);
  }
  return manifest;
}

export async function checkGatewayFirmware() {
  try {
    const found = new Map();
    let id = DIR;
    if (DIR) {
      for (const name of await readdir(DIR)) found.set(name, await readFile(`${DIR}/${name}`));
    } else {
      const rel = await (await github(`https://api.github.com/repos/${REPO}/releases/latest`, 'application/vnd.github+json')).json();
      id = rel.id;
      if (id === current) return true;
      if (rel.assets.reduce((sum, a) => sum + a.size, 0) > MAX) throw new Error('the release is too large');
      for (const a of rel.assets) found.set(a.name, Buffer.from(await (await github(a.url, 'application/octet-stream')).arrayBuffer()));
    }
    const manifest = check(found);
    files = found;
    current = id;
    console.log(`gateway firmware ${manifest.version} for ${manifest.images.length} boards`);
    return true;
  } catch (e) {
    console.error('gateway firmware:', e.message); // keep offering what we have
  }
}

/** Answers GET /api/gateway-firmware/<file>. */
export function sendGatewayFirmware(res, name) {
  const data = files.get(name);
  const type = name.endsWith('.json') ? 'application/json' : /\.(bin|sig)$/.test(name) ? 'application/octet-stream' : 'text/plain; charset=utf-8';
  res.writeHead(data ? 200 : 404, { 'content-type': type, 'cache-control': 'no-cache', ...(data && { 'content-length': data.length }) });
  res.end(data);
}
