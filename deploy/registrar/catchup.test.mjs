// Tests catch-up against a real Mosquitto:  MQTT_URL=… ADMIN_PASSWORD=… CATCH_UP_TESTING=1 node --test catchup.test.mjs
// Give it a broker of its own: it creates and deletes families.
import test from 'node:test';
import assert from 'node:assert/strict';
import mqtt from 'mqtt';
import { CatchUp, diskRisk } from './catchup.mjs';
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

test('only offered when memory cannot end up on disk', () => {
  delete process.env.CATCH_UP_TESTING;
  const H = 'Filename Type Size Used Priority\n', none = () => 'none';
  assert.equal(diskRisk({ swaps: H, limit: null }), null);
  assert.equal(diskRisk({ swaps: `${H}/dev/zram0 partition 1 1 100`, limit: null, backing: none }), null);
  assert.match(diskRisk({ swaps: `${H}/dev/zram0 partition 1 1 100`, limit: null, backing: () => '/dev/loop0' }), /overflow/);
  assert.match(diskRisk({ swaps: `${H}/dev/zram0 partition 1 1 100`, limit: null, backing: () => null }), /overflow/);
  assert.match(diskRisk({ swaps: `${H}/dev/zram0 partition 1 1 100\n/var/swap file 1 1 -2`, limit: null, backing: none }), /swap on disk/);
  assert.match(diskRisk({ swaps: `${H}/var/swap file 1 1 -2`, limit: 'max' }), /swap on disk/);
  assert.equal(diskRisk({ swaps: `${H}/var/swap file 1 1 -2`, limit: '0' }), null);
  assert.ok(diskRisk({ swaps: null, limit: null }));
  process.env.CATCH_UP_TESTING = '1';
});

test('against a broker', async (t) => {
  const ds = new Dynsec();
  await ds.ready();
  let risk = null;
  const cu = new CatchUp(ds, { risk: () => risk });
  await sleep(500);
  const a = await createFamily(ds), b = await createFamily(ds), A = await connect(a), B = await connect(b);
  const slug = (f) => f.username;
  t.after(async () => { cu.close(); A.end(true); B.end(true); await deleteFamily(ds, slug(a)); await deleteFamily(ds, slug(b)); ds.close(); });

  await t.test('off by default: nothing is kept', async () => {
    send(A, a, 'before'); await sleep(300);
    assert.equal(cu.families.size, 0); assert.equal(cu.size, 0);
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
    cu.families.get(slug(a)).packets[0].at -= 7200;
    assert.deepEqual([...await ask(A, a, Date.now() / 1000 - 3600)], ['two']);
  });
  await t.test('deleted and wiped when too old', () => {
    const f = cu.families.get(slug(a)), old = f.packets[0].bytes;
    f.packets[0].at -= 48 * 3600;
    cu.expire();
    assert.equal(f.packets.length, 1); assert.ok(old.every((x) => x === 0));
  });
  await t.test('a long answer arrives whole and in order', async () => {
    const want = ['two'];
    for (let i = 0; i < 1500; i++) { const s = `${i}:`.padEnd(180, 'x'); want.push(s); send(A, a, s); if (i % 100 === 99) await sleep(30); }
    await sleep(500);
    const got = await ask(A, a, 0, 20000);
    assert.deepEqual([...got], want); assert.ok(got.sizes.length > 10);
  });
  await t.test('limits hold, and the oldest go first', () => {
    const f = cu.families.get(slug(a)); cu.perFamily = 100_000;
    cu.keep(slug(a), Buffer.alloc(200, 1)); assert.ok(f.size <= 100_000); assert.equal(f.packets.at(-1).bytes[0], 1);
    cu.total = 20_000; cu.keep(slug(a), Buffer.alloc(200, 2)); assert.ok(cu.size <= 20_000);
    cu.keep(slug(a), Buffer.alloc(5000)); assert.equal(f.packets.at(-1).bytes[0], 2); // too big to be a packet
    assert.equal(cu.size, f.packets.reduce((n, p) => n + p.bytes.length + 250, 0));
  });
  await t.test('turning it off deletes everything at once; an older choice changes nothing', async () => {
    const f = cu.families.get(slug(a)), kept = f.packets.map((p) => p.bytes);
    choose(A, a, false, 5); await sleep(300); assert.ok(cu.families.has(slug(a)));
    choose(A, a, false); await sleep(300);
    assert.equal(cu.families.size, 0); assert.equal(cu.size, 0); assert.ok(kept.every((k) => k.every((x) => x === 0)));
    send(A, a, 'after'); await sleep(200); assert.deepEqual([...await ask(A, a)], []);
  });
  await t.test('dropped if memory could end up on disk, and the choice returns afterwards', async () => {
    choose(A, a, true); await sleep(300); send(A, a, 'x'); await sleep(200); assert.ok(cu.size > 0);
    risk = 'swap on disk'; cu.check(); assert.equal(cu.size, 0); assert.equal(cu.offered, null);
    risk = null; cu.check(); await sleep(500); assert.ok(cu.families.has(slug(a))); assert.deepEqual(cu.offered, { hours: 48 });
  });
  await t.test('forgotten when the family is deleted', () => { cu.only([], Date.now() + 1); assert.equal(cu.families.size, 0); });
});
