// Tests catch-up against a real Mosquitto:  MQTT_URL=… ADMIN_PASSWORD=… node --test catchup.test.mjs
// Give it a broker of its own: it creates and deletes families.
import test from 'node:test';
import assert from 'node:assert/strict';
import mqtt from 'mqtt';
import { CatchUp, lockedMemory } from './catchup.mjs';
import { Dynsec, createFamily, deleteFamily, env } from './lib.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const connect = (fam) => new Promise((res, rej) => {
  const c = mqtt.connect(env.mqttUrl, { username: fam.username, password: fam.password, reconnectPeriod: 0 });
  c.on('connect', () => res(c)); c.on('error', rej);
});
/** Ask as the app does, and collect the whole answer. */
const ask = (c, fam, since = 0, ms = 8000) => new Promise((res, rej) => {
  const out = [], sizes = [], t = setTimeout(() => { c.off('message', on); rej(new Error('no answer')); }, ms);
  let next = 0;
  const on = (topic, b) => {
    if (topic !== `${fam.topic}/lykta/missed`) return;
    assert.equal(b[0], 1); assert.equal(b.readUInt16BE(2), next++); assert.ok(b.length <= 16384);
    sizes.push(b.length);
    for (let i = 8; i < b.length;) { const n = b.readUInt16BE(i + 4); out.push(b.subarray(i + 6, i + 6 + n).toString()); i += 6 + n; }
    if (b[1]) { clearTimeout(t); c.off('message', on); res(Object.assign(out, { sizes })); }
  };
  c.on('message', on);
  c.subscribe(`${fam.topic}/lykta/missed`, () => c.publish(`${fam.topic}/lykta/want`, JSON.stringify({ since })));
});
const choose = (c, fam, on, u = Date.now()) => c.publish(`${fam.topic}/lykta/keep`, JSON.stringify({ on, u }), { retain: true });
const send = (c, fam, text, sub = '2/e/Family/!a') => c.publish(`${fam.topic}/${sub}`, text);

test('holds nothing without locked memory', () => {
  const cu = new CatchUp({}, { allocate: () => null });
  assert.equal(cu.offered, null); assert.equal(cu.families.size, 0);
  assert.equal(new CatchUp({}, { hours: 0 }).offered, null);
});

test('against a broker', async (t) => {
  const ds = new Dynsec();
  await ds.ready();
  const cu = new CatchUp(ds, { total: 4 * 1024 * 1024 });
  assert.deepEqual(cu.offered, { hours: 48 }, 'build locked.node first (see locked.c)');
  const dirty = () => cu.memory.reduce((n, x) => n + (x !== 0), 0);
  const age = (p, s) => cu.memory.writeUInt32BE(cu.arrived(p) - s, p.slot * 384);
  await sleep(500);
  const a = await createFamily(ds), b = await createFamily(ds), A = await connect(a), B = await connect(b);
  const slug = (f) => f.username;
  t.after(async () => { cu.close(); A.end(true); B.end(true); await deleteFamily(ds, slug(a)); await deleteFamily(ds, slug(b)); ds.close(); });

  await t.test('off by default: nothing is kept', async () => {
    send(A, a, 'before'); await sleep(300);
    assert.equal(cu.families.size, 0); assert.equal(dirty(), 0);
    assert.deepEqual([...await ask(A, a)], []); // and the app isn't left waiting
  });
  await t.test('kept once chosen, only for that family, and without PKI packets', async () => {
    choose(A, a, true); await sleep(300);
    send(A, a, 'one'); send(A, a, 'secret', '2/e/PKI/!a'); send(B, b, 'other'); send(A, a, 'two'); await sleep(300);
    assert.deepEqual([...await ask(A, a)], ['one', 'two']);
    assert.deepEqual([...await ask(B, b)], []);
    assert.equal(cu.families.has(slug(b)), false);
  });
  await t.test("another family can't ask for or listen to it", async () => {
    let heard = 0;
    const [g] = await new Promise((r) => B.subscribe(`${a.topic}/lykta/missed`, (e, granted) => r(granted ?? [{ qos: 128 }])));
    B.on('message', (topic) => { if (topic.startsWith(a.topic)) heard++; });
    const before = cu.families.get(slug(a)).answered;
    B.publish(`${a.topic}/lykta/want`, '{"since":0}'); B.publish(`${a.topic}/lykta/keep`, `{"on":false,"u":${Date.now() + 1e6}}`, { retain: true });
    await sleep(500);
    assert.equal(cu.families.get(slug(a)).answered, before); assert.ok(cu.families.has(slug(a)));
    await ask(A, a);
    assert.equal(heard, 0, `subscribe answered ${g.qos}`);
  });
  await t.test('only what is new enough', async () => {
    age(cu.families.get(slug(a)).packets[0], 7200);
    assert.deepEqual([...await ask(A, a, Date.now() / 1000 - 3600)], ['two']);
  });
  await t.test('deleted and wiped when too old', () => {
    const f = cu.families.get(slug(a)), old = cu.entry(f.packets[0]);
    age(f.packets[0], 48 * 3600);
    cu.expire();
    assert.equal(f.packets.length, 1); assert.ok(old.length > 6 && old.every((x) => x === 0));
  });
  await t.test('a long answer arrives whole and in order', async () => {
    const want = ['two'];
    for (let i = 0; i < 1500; i++) { const s = `${i}:`.padEnd(180, 'x'); want.push(s); send(A, a, s); if (i % 100 === 99) await sleep(30); }
    await sleep(500);
    const got = await ask(A, a, 0, 20000);
    assert.deepEqual([...got], want); assert.ok(got.sizes.length > 10);
  });
  await t.test('never mixes in what took the place of a deleted packet', async () => {
    const f = cu.families.get(slug(a)), sent = [], real = cu.send;
    choose(B, b, true); await sleep(300);
    cu.send = (sl, since, n, parts) => {
      sent.push(...parts.map((p) => p.subarray(6).toString()));
      if (n === 0) { cu.shed(f, 1000); for (let i = 0; i < 1000; i++) cu.keep(slug(b), Buffer.from('of family b')); }
    };
    await cu.answer(slug(a), f, 0);
    cu.send = real; choose(B, b, false); await sleep(200);
    assert.ok(sent.length > 100); assert.ok(!sent.includes('of family b'));
  });
  await t.test('limits hold, and the oldest go first', () => {
    const f = cu.families.get(slug(a)), last = () => cu.entry(f.packets.at(-1))[6]; cu.perFamily = 300;
    cu.keep(slug(a), Buffer.alloc(200, 1)); cu.shed(f, f.packets.length - 299);
    for (let i = 0; i < 50; i++) cu.keep(slug(a), Buffer.alloc(200, 1));
    assert.ok(f.packets.length <= 300); assert.equal(last(), 1);
    cu.slots = cu.used; cu.perFamily = 1e9;
    for (let i = 0; i < cu.slots + 500; i++) cu.keep(slug(a), Buffer.alloc(200, 2));
    assert.ok(f.packets.length <= cu.slots); assert.equal(cu.used, cu.slots); assert.equal(new Set(f.packets.map((p) => p.slot)).size, f.packets.length);
    cu.keep(slug(a), Buffer.alloc(5000)); assert.equal(last(), 2); // too big to be a packet
    const biggest = Buffer.alloc(378, 3); cu.keep(slug(a), biggest); assert.equal(cu.entry(f.packets.at(-1)).length, 384); assert.equal(biggest[0], 0);
  });
  await t.test('turning it off deletes everything at once; an older choice changes nothing', async () => {
    choose(A, a, false, 5); await sleep(300); assert.ok(cu.families.has(slug(a)));
    choose(A, a, false); await sleep(300);
    assert.equal(cu.families.size, 0); assert.equal(dirty(), 0);
    send(A, a, 'after'); await sleep(200); assert.deepEqual([...await ask(A, a)], []); assert.equal(dirty(), 0);
  });
  await t.test('the choice returns after a restart of this process', async () => {
    choose(A, a, true); await sleep(300);
    const ds2 = new Dynsec(); await ds2.ready();
    const again = new CatchUp(ds2, { total: 1024 * 1024 }); await sleep(500);
    const found = again.families.has(slug(a)); again.close(); ds2.close();
    assert.ok(found);
  });
  await t.test('forgotten when the family is deleted', () => { cu.only([], Date.now() + 1); assert.equal(cu.families.size, 0); });
});

test('locked memory', { skip: process.platform !== 'linux' }, async () => {
  const fs = await import('node:fs');
  const m = lockedMemory(4 * 1024 * 1024); m.fill(1);
  const maps = fs.readFileSync('/proc/self/smaps', 'utf8').split(/\n(?=[0-9a-f]+-[0-9a-f]+ )/).filter((x) => /VmFlags:.* lo .*/.test(x) && / dd /.test(x));
  assert.ok(maps.some((x) => +/Locked: +(\d+)/.exec(x)[1] >= 4096), 'locked, and left out of crash dumps');
});
