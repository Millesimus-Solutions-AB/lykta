// Catch-up: a family can choose to have the packets its gateway sends kept for a while, so that whoever opens Lykta next
// gets the positions sent while nobody had it open. Off unless the family turns it on.
//   - What is kept is what passed through anyway: packets encrypted with a key the server never gets.
//   - In this process's memory only, never on disk. Computers can move memory to disk by themselves (swap), so catch-up
//     is only offered while that can't happen here, and everything is dropped if it becomes possible (memoryOnly).
//   - Gone when it is too old, when the family turns it off, and when this process stops.
// Topics, below the family's own (only its members can use them; packets themselves are never sent out again as packets):
//   lykta/keep    retained, app -> here: {"on":true,"u":<ms>}, the family's choice. The apps remember it and repeat it.
//   lykta/want    app -> here: {"since":<s>}
//   lykta/missed  here -> app: [version 1][1 if last][u16 number, from 0][u32 since], then per packet [u32 arrived][u16 length][bytes]
import fs from 'node:fs';
import { env } from './lib.mjs';

const MB = 1024 * 1024;
const MAX_PACKET = 1024; // a Meshtastic packet in its MQTT envelope is at most about 500
const OVERHEAD = 250; // what an entry costs besides its bytes, roughly
const BATCH = 12_000; // the broker passes on at most 16 KB at a time
const PAUSE = 100; // ms between batches, so a phone on a slow network keeps up
const COOLDOWN = 3000; // ms between answers to one family; requests in between are answered together

const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };

/** null when this computer can't move our memory to a disk, otherwise why it could. */
export function diskRisk({ swaps = read('/proc/swaps'), limit = read('/sys/fs/cgroup/memory.swap.max'),
  backing = (dev) => read(`/sys/block/${dev}/backing_dev`) } = {}) {
  if (process.env.CATCH_UP_TESTING === '1') return null;
  if (limit === '0') return null; // this container may not use swap (memswap_limit in docker-compose.yml)
  if (swaps == null) return "can't tell whether this computer uses swap";
  for (const line of swaps.split('\n').slice(1).filter(Boolean)) {
    const dev = /^\/dev\/(zram\d+)\s/.exec(line)?.[1]; // compressed memory: fine, unless it overflows to a file
    if (!dev) return `swap on disk (${line.split(/\s+/)[0]})`;
    if (backing(dev) !== 'none') return `${dev} may overflow to disk (${backing(dev) ?? 'unknown'})`;
  }
  return null;
}

export class CatchUp {
  constructor(ds, { hours = +(process.env.CATCH_UP_HOURS || 48), perFamily = 2 * MB, total = +(process.env.CATCH_UP_MB || 64) * MB,
    prefix = env.topicPrefix, risk = diskRisk } = {}) {
    Object.assign(this, { ds, hours: hours > 0 ? hours : 0, perFamily, total, prefix, risk });
    this.families = new Map(); // slug -> { packets: [{ at, bytes }], size, u, ... }
    this.size = 0;
    this.why = null;
    if (!this.hours) return;
    this.control = ['keep', 'want'].map((x) => `${prefix}+/lykta/${x}`);
    this.check();
    this.topic = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([a-z0-9-]{4,41})/(?:lykta/(keep|want)|2/e/(.+))$`);
    ds.client.on('message', (topic, payload, packet) => this.receive(topic, payload, packet));
    ds.client.on('connect', () => this.listen().catch((e) => console.error('catch-up:', e.message)));
    if (ds.connected) this.listen().catch((e) => console.error('catch-up:', e.message));
    this.timer = setInterval(() => { this.check(); this.expire(); }, 60_000);
    this.timer.unref?.();
  }
  /** What the app is told: how long, or null when it isn't offered. */
  get offered() { return this.hours && !this.why ? { hours: this.hours } : null; }

  check() {
    const why = this.risk();
    if (why && why !== this.why) console.error(`catch-up is not offered: ${why}`);
    if (!why && this.why) console.log('catch-up is offered again');
    const back = this.why && !why;
    this.why = why;
    if (why) {
      for (const slug of [...this.families.keys()]) this.drop(slug);
      this.ds.client.unsubscribe(this.control); // so that subscribing again brings the choices back
    } else if (back) this.listen().catch((e) => console.error('catch-up:', e.message));
  }

  async listen() {
    if (!this.offered) return;
    // The admin account may listen to everything but send nothing to families: allow just the answers.
    await this.ds.run([{ command: 'addRoleACL', rolename: 'admin', acltype: 'publishClientSend', topic: `${this.prefix}+/lykta/missed`, priority: 0, allow: true }],
      { allowErrors: ['already exists'] });
    this.ds.client.subscribe(this.control);
  }

  receive(topic, payload, packet) {
    const m = this.topic.exec(topic);
    if (!m || !this.offered) return;
    const [, slug, what, rest] = m;
    if (what) {
      let msg; try { msg = JSON.parse(payload.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (what === 'keep') this.choose(slug, msg.on === true, +msg.u || 0);
      else this.want(slug, Math.max(0, +msg.since || 0));
    } else if (!packet?.retain && !rest.startsWith('PKI/')) this.keep(slug, payload); // PKI: between two radios, no app can read it
  }

  choose(slug, on, u) {
    const f = this.families.get(slug);
    if (!on) { if (!f || u >= f.u) this.drop(slug); return; }
    if (f) { f.u = Math.max(f.u, u); return; }
    this.families.set(slug, { packets: [], size: 0, u, since: Date.now(), asked: null, answered: 0, timer: null });
    // Only the packets of families that chose this ever reach this process.
    this.ds.client.subscribe(`${this.prefix}${slug}/2/e/#`);
  }

  drop(slug) {
    const f = this.families.get(slug);
    if (!f) return;
    this.families.delete(slug);
    clearTimeout(f.timer);
    this.shed(f, f.packets.length);
    this.ds.client.unsubscribe(`${this.prefix}${slug}/2/e/#`);
  }

  keep(slug, payload) {
    const f = this.families.get(slug);
    if (!f || !payload.length || payload.length > MAX_PACKET) return;
    const bytes = Buffer.allocUnsafeSlow(payload.length); // memory of its own, so wiping it leaves nothing behind
    payload.copy(bytes);
    f.packets.push({ at: Math.floor(Date.now() / 1000), bytes });
    const cost = bytes.length + OVERHEAD;
    f.size += cost; this.size += cost;
    while (f.size > this.perFamily) this.shed(f, Math.ceil(f.packets.length / 20));
    while (this.size > this.total) { // full: the family with the most gives up its oldest
      const most = [...this.families.values()].reduce((a, b) => (b.size > a.size ? b : a));
      this.shed(most, Math.ceil(most.packets.length / 20));
    }
  }

  /** Remove a family's n oldest packets, and wipe them rather than wait for the memory to be reused. */
  shed(f, n) {
    for (const p of f.packets.splice(0, n)) {
      const cost = p.bytes.length + OVERHEAD;
      f.size -= cost; this.size -= cost;
      p.bytes.fill(0);
    }
  }

  expire(now = Date.now() / 1000) {
    const oldest = now - this.hours * 3600;
    for (const f of this.families.values()) {
      const n = f.packets.findIndex((p) => p.at >= oldest);
      this.shed(f, n < 0 ? f.packets.length : n);
    }
  }

  /** Forget families that no longer exist. asked: when the list was asked for (ms); newer ones may be missing from it. */
  only(slugs, asked) {
    const known = new Set(slugs);
    for (const [slug, f] of [...this.families]) if (!known.has(slug) && f.since < asked) this.drop(slug);
  }

  want(slug, since) {
    const f = this.families.get(slug);
    if (!f) return void this.send(slug, since, 0, [], true); // nothing kept: say so, instead of letting the app wait
    f.asked = Math.min(f.asked ?? Infinity, since);
    if (f.timer) return;
    f.timer = setTimeout(async () => {
      const from = f.asked;
      f.asked = null;
      try { await this.answer(slug, f, from); } catch (e) { console.error('catch-up:', e.message); }
      f.timer = null;
      f.answered = Date.now();
      if (f.asked != null && this.families.get(slug) === f) this.want(slug, f.asked);
    }, Math.max(0, f.answered + COOLDOWN - Date.now()));
  }

  async answer(slug, f, since) {
    this.expire();
    const list = f.packets.filter((p) => p.at >= since);
    let batch = [], size = 0, n = 0;
    for (const p of list) {
      if (size + p.bytes.length + 6 > BATCH) {
        this.send(slug, since, n++, batch, false);
        batch = []; size = 0;
        await new Promise((r) => setTimeout(r, PAUSE));
        if (this.families.get(slug) !== f) return; // turned off meanwhile
      }
      const head = Buffer.alloc(6);
      head.writeUInt32BE(p.at, 0); head.writeUInt16BE(p.bytes.length, 4);
      batch.push(head, p.bytes);
      size += p.bytes.length + 6;
    }
    this.send(slug, since, n, batch, true);
  }

  send(slug, since, n, parts, last) {
    if (!this.ds.connected) return; // mqtt.js would save it up; the app asks again anyway
    const head = Buffer.alloc(8);
    head[0] = 1; head[1] = last ? 1 : 0; head.writeUInt16BE(n, 2); head.writeUInt32BE(Math.min(0xffffffff, Math.floor(since)), 4);
    this.ds.client.publish(`${this.prefix}${slug}/lykta/missed`, Buffer.concat([head, ...parts]), { qos: 0 });
  }

  close() { clearInterval(this.timer); for (const slug of [...this.families.keys()]) this.drop(slug); }
}
