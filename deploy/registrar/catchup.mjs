// Catch-up: a family can choose to have the packets its gateway sends kept for a while, so that whoever opens Lykta next
// gets the positions sent while nobody had it open. Off unless the family turns it on.
//   - What is kept is what passed through anyway: packets encrypted with a key the server never gets.
//   - In memory only, never on disk. Computers can move memory to disk by themselves (swap), so the packets are held in
//     memory that is locked against that (locked.c). Without it, catch-up isn't offered.
//   - Gone when it is too old, when the family turns it off, and when this process stops.
// Topics, below the family's own (only its members can use them; packets themselves are never sent out again as packets):
//   lykta/keep    retained, app -> here: {"on":true,"u":<ms>}, the family's choice. The apps remember it and repeat it.
//   lykta/want    app -> here: {"since":<s>}
//   lykta/missed  here -> app: [version 1][1 if last][u16 number, from 0][u32 since], then per packet [u32 arrived][u16 length][bytes]
import { createRequire } from 'node:module';
import { env } from './lib.mjs';

const MB = 1024 * 1024;
const HEAD = 6; // [u32 arrived][u16 length], then the packet
const SLOT = 384; // a Meshtastic packet in its MQTT envelope is at most about 330
const BATCH = 12_000; // the broker passes on at most 16 KB at a time
const PAUSE = 100; // ms between batches, so a phone on a slow network keeps up
const COOLDOWN = 3000; // ms between answers to one family; requests in between are answered together

/** Memory the system may not write to disk (locked.c), as much of what we ask for as it allows. Null: none. */
export function lockedMemory(bytes) {
  let allocate;
  try { ({ allocate } = createRequire(import.meta.url)('./locked.node')); } catch (e) {
    console.error('catch-up is not offered: locked.node is missing or was built for another system', e.code ?? e.message);
    return null;
  }
  for (let n = bytes; n >= MB; n /= 2) {
    const memory = allocate(Math.floor(n));
    if (memory) return memory;
  }
  console.error('catch-up is not offered: this system allows no locked memory (ulimit memlock)');
  return null;
}

export class CatchUp {
  constructor(ds, { hours = +(process.env.CATCH_UP_HOURS || 48), perFamily = 2 * MB, total = +(process.env.CATCH_UP_MB || 64) * MB,
    prefix = env.topicPrefix, allocate = lockedMemory } = {}) {
    Object.assign(this, { ds, prefix, hours: hours > 0 ? hours : 0, perFamily: Math.floor(perFamily / SLOT) });
    // slug -> { packets: [{ slot }], u, ... }. What was sent, and when, is only in the locked memory.
    this.families = new Map();
    this.memory = this.hours ? allocate(total) : null;
    this.used = 0; // slots taken into use so far
    this.free = []; // slots given back, used again first
    if (!this.memory) return;
    this.slots = Math.floor(this.memory.length / SLOT);
    console.log(`catch-up is offered: up to ${this.hours} h, ${Math.round(this.memory.length / MB)} MB of memory that is never written to disk`);
    this.topic = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([a-z0-9-]{4,41})/(?:lykta/(keep|want)|2/e/(.+))$`);
    ds.client.on('message', (topic, payload, packet) => this.receive(topic, payload, packet));
    ds.client.on('connect', () => this.listen().catch((e) => console.error('catch-up:', e.message)));
    if (ds.connected) this.listen().catch((e) => console.error('catch-up:', e.message));
    this.timer = setInterval(() => this.expire(), 60_000);
    this.timer.unref?.();
  }
  /** What the app is told: how long, or null when it isn't offered. */
  get offered() { return this.memory ? { hours: this.hours } : null; }
  arrived(p) { return this.memory.readUInt32BE(p.slot * SLOT); }
  /** An entry as it is sent: [u32 arrived][u16 length][bytes] */
  entry(p) { const i = p.slot * SLOT; return this.memory.subarray(i, i + HEAD + this.memory.readUInt16BE(i + 4)); }

  async listen() {
    // The admin account may listen to everything but send nothing to families: allow just the answers.
    await this.ds.run([{ command: 'addRoleACL', rolename: 'admin', acltype: 'publishClientSend', topic: `${this.prefix}+/lykta/missed`, priority: 0, allow: true }],
      { allowErrors: ['already exists'] });
    this.ds.client.subscribe(['keep', 'want'].map((x) => `${this.prefix}+/lykta/${x}`));
  }

  receive(topic, payload, packet) {
    const m = this.topic.exec(topic);
    if (!m) return;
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
    this.families.set(slug, { packets: [], u, since: Date.now(), asked: null, answered: 0, timer: null });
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
    if (!f || !payload.length || payload.length > SLOT - HEAD) return;
    if (f.packets.length >= this.perFamily) this.shed(f, Math.ceil(f.packets.length / 20));
    if (!this.free.length && this.used === this.slots) { // full: the family with the most gives up its oldest
      const most = [...this.families.values()].reduce((a, b) => (b.packets.length > a.packets.length ? b : a));
      this.shed(most, Math.ceil(most.packets.length / 20));
    }
    const slot = this.free.pop() ?? this.used++, i = slot * SLOT;
    this.memory.writeUInt32BE(Math.floor(Date.now() / 1000), i);
    this.memory.writeUInt16BE(payload.length, i + 4);
    payload.copy(this.memory, i + HEAD);
    payload.fill(0); // the copy it arrived in is ordinary memory
    f.packets.push({ slot });
  }

  /** Remove a family's n oldest packets, and wipe them rather than wait for the memory to be reused. */
  shed(f, n) {
    for (const p of f.packets.splice(0, n)) {
      this.memory.fill(0, p.slot * SLOT, (p.slot + 1) * SLOT);
      this.free.push(p.slot);
      p.slot = -1; // an answer on its way may still have it in its list, and the slot may become another family's
    }
  }

  expire(now = Date.now() / 1000) {
    const oldest = now - this.hours * 3600;
    for (const f of this.families.values()) {
      const n = f.packets.findIndex((p) => this.arrived(p) >= oldest);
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
    const list = f.packets.filter((p) => this.arrived(p) >= since);
    let batch = [], size = 0, n = 0;
    for (const p of list) {
      if (size + SLOT > BATCH) {
        this.send(slug, since, n++, batch, false);
        batch = []; size = 0;
        await new Promise((r) => setTimeout(r, PAUSE));
        if (this.families.get(slug) !== f) return; // turned off meanwhile
      }
      if (p.slot < 0) continue; // deleted meanwhile
      const entry = this.entry(p);
      batch.push(entry);
      size += entry.length;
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
