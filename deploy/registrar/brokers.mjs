// The brokers families can be placed on. The main server's own broker is always first; extra brokers run on other
// machines (deploy/broker/) and are listed in BROKERS. Each new family goes to the broker with the fewest families;
// a family then stays on its broker, because its home gateway and setup link carry that broker's address.
import { Dynsec, env, listFamilies, listGroups } from './lib.mjs';
import { CatchUp } from './catchup.mjs';

/** BROKERS=b.track.example.org,c.track.example.org  →  extra brokers, reached by the registrar over TLS (8883). */
export function brokerList() {
  const domain = process.env.DOMAIN || 'localhost';
  const list = [{
    id: 'main',
    adminUrl: env.mqttUrl,
    browser: process.env.BROWSER_BROKER ?? `wss://${domain}/mqtt`,
    gateway: { address: process.env.GATEWAY_ADDRESS || `${domain}:8883`, tls: (process.env.GATEWAY_TLS || 'true') === 'true' },
  }];
  for (const host of (process.env.BROKERS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error(`BROKERS: "${host}" is not a host name`);
    const id = host.split('.')[0];
    list.push({
      id,
      // BROKER_ADMIN_URL_<id> is only for testing; normally the admin account connects over TLS like a gateway.
      adminUrl: process.env[`BROKER_ADMIN_URL_${id}`] || `mqtts://${host}:8883`,
      browser: process.env[`BROKER_BROWSER_${id}`] || `wss://${host}/mqtt`,
      gateway: { address: `${host}:8883`, tls: true },
    });
  }
  return list;
}

export class Brokers {
  /** catchUp: only for the server itself; the admin script doesn't keep anything. */
  constructor(list = brokerList(), { catchUp = false } = {}) {
    this.list = list.map((b) => ({ ...b, ds: new Dynsec({ url: b.adminUrl }), families: null }));
    if (catchUp) for (const b of this.list) b.catchUp = new CatchUp(b.ds);
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 10 * 60_000);
    this.timer.unref?.();
  }
  get main() { return this.list[0]; }
  /** Recount families per broker (also catches families added or removed with the admin script). */
  async refresh() {
    await Promise.all(this.list.map(async (b) => {
      try {
        const asked = Date.now(), slugs = await listFamilies(b.ds);
        b.families = slugs.length;
        b.catchUp?.only(slugs, asked);
      } catch { /* unreachable: keep the last count */ }
    }));
    // Not counted yet: no new families can be placed there, so try again soon. (Happens the first time catch-up starts:
    // the broker disconnects a login whose permissions change.)
    if (!this.closed && this.list.some((b) => b.families == null)) setTimeout(() => this.refresh(), 3000).unref?.();
  }
  /** Reachable broker with the fewest families. */
  pick() {
    const up = this.list.filter((b) => b.ds.connected && b.families != null);
    if (!up.length) throw new Error('No broker reachable');
    return up.reduce((a, b) => (b.families < a.families ? b : a));
  }
  /** For /api/healthz, which anyone can read: not how many families there are. */
  status() {
    return Object.fromEntries(this.list.map((b) => [b.id, { up: b.ds.connected }]));
  }
  /** The broker a family's or group's account is on (for the admin script). */
  async find(slug) {
    const list = slug.startsWith('grp-') ? listGroups : listFamilies;
    for (const b of this.list) if ((await list(b.ds).catch(() => [])).includes(slug)) return b;
    return null;
  }
  close() { this.closed = true; clearInterval(this.timer); for (const b of this.list) { b.catchUp?.close(); b.ds.close(); } }
}
