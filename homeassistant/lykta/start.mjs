// Starts everything Lykta needs inside the Home Assistant app: Mosquitto, the registrar and Caddy.
// If one of them stops, the whole app stops, so Home Assistant shows it (and restarts it if Watchdog is on).
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { LYKTA_APP: APP = '/app', LYKTA_DATA: DATA = '/data', LYKTA_RUN: RUN = '/run/lykta', SUPERVISOR_TOKEN } = process.env;
const PLUGIN = process.env.LYKTA_DYNSEC || '/usr/lib/mosquitto_dynamic_security.so';
const OWN_NAMES = process.env.LYKTA_OWN_NAMES || '/usr/lib/lykta_own_names.so';
const SUPERVISOR = process.env.LYKTA_SUPERVISOR || 'http://supervisor';
const root = process.getuid() === 0;
const options = JSON.parse(fs.readFileSync(path.join(DATA, 'options.json'), 'utf8'));

async function supervisor(what) {
  const r = await fetch(`${SUPERVISOR}${what}`, { headers: { authorization: `Bearer ${SUPERVISOR_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Home Assistant answered ${r.status}`);
  return (await r.json()).data;
}

/** Where gateways in the home reach Mosquitto: this machine's address and the port chosen under Network. */
async function gatewayAddress() {
  let port = 1885;
  try { port = (await supervisor('/addons/self/info')).network?.['1883/tcp'] ?? null; } catch (e) { console.error('reading the port:', e.message); }
  if (!port) console.error('The gateway port (1883/tcp) is closed under Network, so home gateways cannot connect.');
  const own = options.gateway_address;
  if (own) return own.includes(':') ? own : `${own}:${port ?? 1885}`;
  const nets = (await supervisor('/network/info')).interfaces ?? [];
  const net = nets.find((n) => n.primary && n.ipv4?.address?.length) ?? nets.find((n) => n.connected && n.ipv4?.address?.length);
  if (!net) throw new Error('no network address found');
  return `${net.ipv4.address[0].split('/')[0]}:${port ?? 1885}`;
}

let gateway;
for (let i = 0; !gateway; i++) {
  try { gateway = await gatewayAddress(); } catch (e) {
    if (i === 5) {
      console.error(`Couldn't find this machine's address (${e.message}). Fill in "Gateway address" under Configuration.`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 3000)); // the network may still be starting
  }
}

// ---- Mosquitto: accounts and the admin password stay in /data, which is part of Home Assistant's backups
const store = path.join(DATA, 'mosquitto'), accounts = path.join(store, 'dynamic-security.json'), secret = path.join(DATA, 'admin-password');
fs.mkdirSync(store, { recursive: true, mode: 0o700 });
fs.mkdirSync(RUN, { recursive: true });
if (!fs.existsSync(secret)) fs.writeFileSync(secret, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 });
const password = fs.readFileSync(secret, 'utf8').trim();
if (!fs.existsSync(accounts) || !fs.statSync(accounts).size) {
  execFileSync('mosquitto_ctrl', ['dynsec', 'init', accounts, 'admin', password], { stdio: ['ignore', 'ignore', 'inherit'] });
}
if (root) execFileSync('chown', ['-R', 'mosquitto:mosquitto', store]);
const conf = fs.readFileSync(path.join(APP, 'mosquitto.conf'), 'utf8')
  .replace(/^plugin .*dynamic_security.*$/m, `plugin ${PLUGIN}`)
  .replace(/^plugin .*own_names.*$/m, `plugin ${OWN_NAMES}`)
  .replace(/^plugin_opt_config_file .*$/m, `plugin_opt_config_file ${accounts}`)
  .replace(/^include_dir .*$/m, `
listener 1884 127.0.0.1
max_connections 10

listener 9001 127.0.0.1
protocol websockets
max_connections 500

listener 1883
max_connections 500`);
const confFile = path.join(RUN, 'mosquitto.conf');
fs.writeFileSync(confFile, conf);

// ---- start
let stopping = false;
const children = [];
function run(name, cmd, args, env = {}) {
  // Mosquitto switches to its own user by itself; the others never need to be root.
  const user = root && name !== 'mosquitto' ? { uid: 65534, gid: 65534 } : {};
  const p = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], env: { PATH: process.env.PATH, HOME: '/tmp', ...env }, ...user });
  p.on('error', (e) => { console.error(`${name}: ${e.message}`); stop(1); });
  p.on('exit', (code) => { if (!stopping) { console.error(`${name} stopped (${code}), so Lykta stops too`); stop(1); } });
  children.push(p);
}
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const p of children) p.kill('SIGTERM');
  setTimeout(() => process.exit(code), 2000);
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));

// Caddy marks requests from the sidebar with this, so the registrar can tell them from anyone who writes the mark themselves.
const home = crypto.randomBytes(32).toString('hex');
const site = options.site?.replace(/\/+$/, '') || '';
run('mosquitto', 'mosquitto', ['-c', confFile]);
run('registrar', process.execPath, [path.join(APP, 'registrar/server.mjs')], {
  MQTT_URL: 'mqtt://127.0.0.1:1884', ADMIN_PASSWORD: password,
  GATEWAY_ADDRESS: gateway, GATEWAY_TLS: 'false',
  SITE_URL: site, BROWSER_BROKER: site ? `${site.replace(/^http/, 'ws')}/mqtt` : '', // empty: wherever the page is shown
  REGISTRATION: options.sign_ups ? 'open' : 'closed', HOME_SIGNUPS: '1', HOME_SECRET: home,
});
run('caddy', 'caddy', ['run', '--config', path.join(APP, 'Caddyfile'), '--adapter', 'caddyfile'],
  { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k === 'LYKTA_SRV' || k === 'LYKTA_INGRESS_FROM')), LYKTA_HOME_SECRET: home });
console.log(`Lykta is starting. Home gateways connect to ${gateway}.${site ? ` Own address: ${site}.` : ''}`);
