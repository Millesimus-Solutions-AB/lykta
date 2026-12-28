// Load test for a Lykta server: how many families can one broker carry, and how fast is the web app delivered?
//
//   node bench.mjs broker [options]   simulated families: one home gateway publishing tracker positions,
//                                     a few phones/browsers subscribed. Ramps up and measures delivery.
//   node bench.mjs web <url> [options] simulated visits: first visits (page + all its files) and returning
//                                     visits (page only; files are cached), at rising concurrency.
//
// On the server, scripts/bench.sh runs this inside the Lykta network (see deploy/README.md).
// The broker test creates temporary family accounts named bench-… and removes them afterwards.
import mqtt from 'mqtt';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { Dynsec, createFamily, deleteFamily, listFamilies, env } from './lib.mjs';

const [mode, ...rest] = process.argv.slice(2);
const opt = (name, def) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : def;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);
const ms = (x) => (Number.isFinite(x) ? `${x < 10 ? x.toFixed(1) : Math.round(x)} ms` : '–');
const pad = (s, n) => String(s).padStart(n);

/** Run fn over items with at most n at a time. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ---------------------------------------------------------------- broker

async function benchBroker() {
  const steps = opt('steps', '100,250,500,1000,2000').split(',').map(Number);
  const browsers = +opt('browsers', 2); // phones/computers with the app open, per family
  const trackers = +opt('trackers', 3); // trackers per family
  const interval = +opt('interval', 30); // seconds between position reports per tracker
  const hold = +opt('hold', 30); // seconds measured per step
  const size = +opt('size', 180); // bytes per message (a Meshtastic ServiceEnvelope with a position)
  const gwUrl = opt('gateway-url', process.env.BENCH_GATEWAY_URL || 'mqtt://mosquitto:1883');
  const brUrl = opt('browser-url', process.env.BENCH_BROWSER_URL || 'ws://mosquitto:9001');
  const maxP99 = +opt('max-p99', 1000);
  const ds = new Dynsec();
  await ds.ready();

  // Leftovers from an interrupted run.
  const old = (await listFamilies(ds)).filter((u) => u.startsWith('bench-'));
  await pool(old, 10, (s) => deleteFamily(ds, s));

  const fams = []; // { slug, password, gw, subs: [] }
  const clients = [];
  let lat = [], sent = 0, recv = 0, expected = 0, connectMs = [], connectErr = 0, measuring = false;
  let stopping = false;

  const cleanup = async () => {
    if (stopping) return; stopping = true;
    for (const c of clients) c.end(true);
    process.stdout.write(`\nRemoving ${fams.length} test families… `);
    await pool(fams, 10, (f) => deleteFamily(ds, f.slug).catch(() => {}));
    console.log('done.');
    ds.close();
  };
  process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

  const connect = (url, username, password) => new Promise((res) => {
    const t0 = performance.now();
    const c = mqtt.connect(url, { username, password, reconnectPeriod: 0, connectTimeout: 15000, keepalive: 60,
      clientId: `bench-${crypto.randomBytes(5).toString('hex')}` });
    clients.push(c);
    c.once('connect', () => { connectMs.push(performance.now() - t0); res(c); });
    c.once('error', () => { connectErr++; c.end(true); res(null); });
    c.on('close', () => { if (!stopping && c.connected === false && c._wasUp) connectErr++; });
    c.once('connect', () => { c._wasUp = true; });
  });

  console.log(`Broker load test: ${browsers} browser(s) and ${trackers} tracker(s) per family, a position every ${interval} s per tracker, ${size} B messages`);
  console.log(`Gateways connect to ${gwUrl}, browsers to ${brUrl}. Each step is measured for ${hold} s.\n`);
  console.log(`${pad('families', 9)} ${pad('connections', 12)} ${pad('msg/s in', 9)} ${pad('msg/s out', 10)} ${pad('p50', 8)} ${pad('p95', 8)} ${pad('p99', 8)} ${pad('max', 8)} ${pad('lost', 7)} ${pad('connect p99', 12)} ${pad('errors', 7)}`);

  const payload = crypto.randomBytes(Math.max(16, size - 8));
  let verdict = null;
  try {
    for (const target of steps) {
      // Add families up to this step.
      const add = Array.from({ length: Math.max(0, target - fams.length) }, (_, i) => `bench-${fams.length + i}-${crypto.randomBytes(3).toString('hex')}`);
      connectMs = []; connectErr = 0;
      await pool(add, 20, async (slug) => {
        const acc = await createFamily(ds, { slug });
        const f = { slug, ...acc, subs: [] };
        fams.push(f);
        const root = `${acc.topic}/2/e/Familj`;
        for (let b = 0; b < browsers; b++) {
          const c = await connect(brUrl, acc.username, acc.password);
          if (!c) continue;
          await c.subscribeAsync(`${root}/#`, { qos: 0 });
          c.on('message', (_t, buf) => {
            if (!measuring || buf.length < 8) return;
            recv++;
            lat.push(Number(process.hrtime.bigint() / 1000n) / 1000 - buf.readDoubleBE(0));
          });
          f.subs.push(c);
        }
        f.gw = await connect(gwUrl, acc.username, acc.password);
        f.topic = `${root}/!${crypto.randomBytes(4).toString('hex')}`;
      });

      // Each family's gateway sends `trackers` positions per interval, spread out in time.
      const timers = fams.filter((f) => f.gw).map((f) => {
        const every = (interval * 1000) / trackers;
        const send = () => {
          if (!f.gw.connected) return;
          const buf = Buffer.concat([Buffer.alloc(8), payload]);
          buf.writeDoubleBE(Number(process.hrtime.bigint() / 1000n) / 1000, 0);
          f.gw.publish(f.topic, buf, { qos: 0 });
          if (measuring) { sent++; expected += f.subs.filter((s) => s.connected).length; }
        };
        const first = setTimeout(() => { send(); f.timer = setInterval(send, every); }, Math.random() * every);
        return () => { clearTimeout(first); clearInterval(f.timer); };
      });
      await sleep(Math.min(10_000, (interval * 1000) / trackers)); // warm up
      lat = []; sent = 0; recv = 0; expected = 0; measuring = true;
      await sleep(hold * 1000);
      measuring = false;
      await sleep(2000); // let the last messages arrive
      timers.forEach((stop) => stop());

      lat.sort((a, b) => a - b);
      connectMs.sort((a, b) => a - b);
      const conns = clients.filter((c) => c.connected).length;
      const lost = expected ? Math.max(0, 1 - recv / expected) : 0;
      const row = { p99: pct(lat, 99), lost };
      console.log(`${pad(fams.length, 9)} ${pad(conns, 12)} ${pad((sent / hold).toFixed(1), 9)} ${pad((recv / hold).toFixed(1), 10)} ${pad(ms(pct(lat, 50)), 8)} ${pad(ms(pct(lat, 95)), 8)} ${pad(ms(row.p99), 8)} ${pad(ms(lat.at(-1)), 8)} ${pad((lost * 100).toFixed(2) + '%', 7)} ${pad(ms(pct(connectMs, 99)), 12)} ${pad(connectErr, 7)}`);
      if (row.p99 > maxP99 || lost > 0.01 || connectErr > 0) {
        verdict = `Limit reached at ${fams.length} families: ${connectErr ? `${connectErr} connections failed` : lost > 0.01 ? `${(lost * 100).toFixed(1)} % of messages lost` : `p99 latency ${ms(row.p99)}`}.`;
        break;
      }
    }
    console.log('\n' + (verdict || `No limit reached up to ${fams.length} families. Raise --steps to find it.`));
    console.log('Watch the server while it runs (docker stats) to see which container runs out of CPU or memory first.');
  } finally {
    await cleanup();
  }
}

// ---------------------------------------------------------------- web

async function benchWeb() {
  const base = (rest.find((a) => /^https?:\/\//.test(a)) || '').replace(/\/$/, '');
  if (!base) throw new Error('Usage: node bench.mjs web https://track.example.org [--steps 10,50,100,200] [--hold 15]');
  const steps = opt('steps', '10,25,50,100,200').split(',').map(Number);
  const hold = +opt('hold', 15);
  const maxP99 = +opt('max-p99', 2000);
  const headers = { 'accept-encoding': 'br, gzip' }; // Node's fetch can't decode zstd

  // What a first visit downloads: the page, then the scripts and styles it references (the map tiles
  // come from the tile servers, not from Lykta).
  const page = await fetch(`${base}/`, { headers });
  if (!page.ok) throw new Error(`${base}/ answered ${page.status}`);
  const html = await page.text();
  // Every file the page names (script tags, preloads, import("./_app/…")), then the modules those import statically.
  const assets = new Set([...html.matchAll(/["'](?:\.)?(\/_app\/[^"']+)["']/g)].map((m) => m[1]));
  const queue = [...assets].filter((x) => x.endsWith('.js'));
  while (queue.length) {
    const a = queue.shift();
    const js = await (await fetch(base + a, { headers })).text();
    for (const m of js.matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+\.(?:js|css))["']/g)) {
      const path = new URL(m[1], base + a).pathname;
      if (!assets.has(path)) { assets.add(path); if (path.endsWith('.js')) queue.push(path); }
    }
  }
  const files = ['/', ...assets];
  console.log(`Web load test for ${base}: a first visit loads ${files.length} files; a returning visit loads the page only.`);
  console.log(`Each step runs for ${hold} s with that many visitors loading at the same time, back to back.\n`);
  console.log(`${pad('visitors', 9)} ${pad('first visits/s', 15)} ${pad('p50', 8)} ${pad('p99', 8)} ${pad('return visits/s', 16)} ${pad('p50', 8)} ${pad('p99', 8)} ${pad('errors', 7)}`);

  const run = async (n, visit) => {
    const times = []; let errors = 0;
    const end = performance.now() + hold * 1000;
    await Promise.all(Array.from({ length: n }, async () => {
      while (performance.now() < end) {
        const t0 = performance.now();
        try { await visit(); times.push(performance.now() - t0); } catch { errors++; await sleep(100); }
      }
    }));
    times.sort((a, b) => a - b);
    return { rate: times.length / hold, p50: pct(times, 50), p99: pct(times, 99), errors };
  };
  // Raw download, not unpacked: unpacking would make this load generator, not the server, the bottleneck.
  const agent = new (base.startsWith('https') ? https : http).Agent({ keepAlive: true, maxSockets: 1000 });
  const get = (f) => new Promise((res, rej) => {
    const req = (base.startsWith('https') ? https : http).get(base + f, { headers, agent }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return rej(new Error(String(r.statusCode))); }
      let n = 0;
      r.on('data', (c) => { n += c.length; }); r.on('end', () => res(n)); r.on('error', rej);
    });
    req.on('error', rej);
  });
  let wire = 0; // bytes a first visit actually transfers (compressed as the server sends it)
  for (const f of files) wire += await get(f);
  const first = async () => { await get('/'); await Promise.all(files.slice(1).map(get)); };
  const back = () => get('/');

  let verdict = null;
  for (const n of steps) {
    const a = await run(n, first);
    const b = await run(n, back);
    console.log(`${pad(n, 9)} ${pad(a.rate.toFixed(1), 15)} ${pad(ms(a.p50), 8)} ${pad(ms(a.p99), 8)} ${pad(b.rate.toFixed(1), 16)} ${pad(ms(b.p50), 8)} ${pad(ms(b.p99), 8)} ${pad(a.errors + b.errors, 7)}`);
    if (a.p99 > maxP99 || a.errors + b.errors > 0) { verdict = `Limit reached at ${n} visitors at once.`; break; }
  }
  console.log(`\nA first visit is about ${Math.round(wire / 1024)} KB over the wire${wire ? '' : ' (size unknown)'}.`);
  console.log(verdict || 'No limit reached. Raise --steps to find it; past some point the network between you and the server is what you measure.');
}

try {
  if (mode === 'broker') await benchBroker();
  else if (mode === 'web') await benchWeb();
  else { console.log('Usage: node bench.mjs broker [--steps 100,250,500] [--browsers 2] [--trackers 3] [--interval 30] [--hold 30]\n       node bench.mjs web <url> [--steps 10,50,100] [--hold 15]'); process.exitCode = 2; }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
