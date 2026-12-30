// Lykta registrar: hands out per-family broker accounts. Stores no personal data: an account is just a random
// name and a password hash inside Mosquitto. Also tells the app the latest Meshtastic firmware version.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { env, upgradeFamilies } from './lib.mjs';
import { Brokers } from './brokers.mjs';
import { LimitError, SignUps } from './signups.mjs';
import { checkGatewayFirmware, sendGatewayFirmware } from './gateway-firmware.mjs';
import { sendMeshtastic } from './meshtastic.mjs';

const cfg = {
  port: +(process.env.PORT || 8080),
  registration: (process.env.REGISTRATION || 'open') === 'open',
  perIpPerHour: +(process.env.RATE_PER_IP_HOUR || 5),
  // Home Assistant (homeassistant/): people logged in there may always create families. Its web server marks their requests with a
  // secret made at every start (start.mjs). Without one, nobody counts as logged in.
  fromHome: process.env.HOME_SIGNUPS === '1',
  homeSecret: Buffer.from(process.env.HOME_SECRET || ''),
};

const brokers = new Brokers(undefined, { catchUp: true });
const ds = brokers.main.ds; // the main server's broker: health and restarts follow it
const upgrade = (b, tries = 3) => upgradeFamilies(b.ds).catch((e) => {
  if (tries > 1) return void setTimeout(() => upgrade(b, tries - 1), 3000);
  console.error(`upgrading families on ${b.id}:`, e.message);
});
for (const b of brokers.list) void upgrade(b);
const signUps = new SignUps(brokers);

// ---- rate limiting (in memory only; nothing about visitors is written anywhere). Limits for the whole server: signups.mjs
const hits = new Map();
function allowed(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length >= cfg.perIpPerHour) return false;
  list.push(now);
  hits.set(ip, list);
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) if (list.every((t) => now - t > 3600_000)) hits.delete(ip);
}, 600_000).unref();

// ---- latest firmware (fetched by the server so visitors' browsers don't contact GitHub)
let firmware = { latest: null, url: null, checkedAt: null };
async function checkFirmware() {
  try {
    const r = await fetch('https://api.github.com/repos/meshtastic/firmware/releases?per_page=20', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'lykta-registrar' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const rel = (await r.json()).find((x) => !x.draft && !x.prerelease);
    const m = rel && /(\d+\.\d+\.\d+)/.exec(rel.tag_name || '');
    if (m) firmware = { latest: m[1], url: rel.html_url, checkedAt: new Date().toISOString() };
    return true;
  } catch (e) {
    console.error('firmware check:', e.message);
  }
}
for (const check of [checkFirmware, checkGatewayFirmware]) {
  // GitHub answers 60 questions an hour per home or server, shared with everything else there: if it says no, ask again soon.
  const again = async () => void setTimeout(again, (await check()) ? 6 * 3600_000 : 20 * 60_000).unref();
  void again();
}

// ---- HTTP
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function isHome(req) {
  const mark = Buffer.from(String(req.headers['x-lykta-home'] || ''));
  return cfg.fromHome && cfg.homeSecret.length >= 32 && mark.length === cfg.homeSecret.length && timingSafeEqual(mark, cfg.homeSecret);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const atHome = isHome(req);
  try {
    if (req.method === 'GET' && url.pathname === '/api/healthz') {
      return send(res, ds.connected ? 200 : 503, { ok: ds.connected, brokers: brokers.status() });
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      return send(res, 200, {
        site: process.env.SITE_URL || null, // public address, when the app is also shown somewhere else
        registration: cfg.registration || atHome,
        groups: !cfg.fromHome, // other families have their own Home Assistant, so their gateways are never here
        topicPrefix: env.topicPrefix,
        catchUp: brokers.main.catchUp.offered, // { hours }, or null: see catchup.mjs
        gateway: brokers.main.gateway, // where gateways go before a family is placed (and for hand-made accounts)
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/firmware') {
      return send(res, 200, firmware);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/gateway-firmware/')) {
      return sendGatewayFirmware(res, url.pathname.slice('/api/gateway-firmware/'.length));
    }
    if (req.method === 'GET' && (url.pathname === '/api/meshtastic' || url.pathname.startsWith('/api/meshtastic/'))) {
      return await sendMeshtastic(res, url.pathname.slice('/api/meshtastic/'.length), ipOf(req));
    }
    if (req.method === 'POST' && (url.pathname === '/api/families' || url.pathname === '/api/groups')) {
      const group = url.pathname === '/api/groups';
      if (!cfg.registration && !atHome) return send(res, 403, { error: 'This server only accepts families and groups added by its admin.' });
      // JSON only: plain HTML forms on other sites can't send this, so they can't create accounts.
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'JSON only' });
      const ip = ipOf(req);
      if (!atHome && !allowed(ip)) return send(res, 429, { error: 'Too many new families or groups from here. Try again in an hour.' });
      if (group) {
        // On the family's own broker, because that is where its gateway is connected.
        let body = '';
        for await (const c of req) if ((body += c).length > 1000) return send(res, 413, { error: 'Too long' });
        const want = (() => { try { return JSON.parse(body).broker; } catch { return null; } })();
        const g = brokers.list.find((x) => x.browser === want) ?? brokers.main;
        return send(res, 201, { ...(await signUps.create('group', g, !atHome)), broker: g.browser });
      }
      const b = brokers.pick();
      const fam = await signUps.create('family', b, !atHome);
      b.families = (b.families ?? 0) + 1;
      // Tell the app where this family lives: browsers and the home gateway connect to this broker.
      return send(res, 201, { ...fam, broker: b.browser, gateway: b.gateway });
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (e instanceof LimitError) return send(res, 503, { error: e.message });
    console.error(req.method, url.pathname, e.message);
    send(res, 500, { error: 'Something went wrong. Try again.' });
  }
});
server.requestTimeout = 10_000;
server.headersTimeout = 5_000;
server.listen(cfg.port, () => console.log(`registrar on :${cfg.port}, registration ${cfg.registration ? 'open' : 'closed'}`));

// If the broker stays unreachable, exit so Docker restarts us with a clean state.
setInterval(() => {
  if (!ds.connected && Date.now() - ds.lastConnected > 120_000) {
    console.error('broker unreachable for 2 minutes, exiting');
    process.exit(1);
  }
}, 10_000).unref();

const stop = () => { server.close(); signUps.close(); brokers.close(); setTimeout(() => process.exit(0), 500).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
