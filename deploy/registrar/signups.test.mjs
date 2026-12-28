// Tests the limits on new accounts against a real Mosquitto:  MQTT_URL=… ADMIN_PASSWORD=… node --test signups.test.mjs
// Give it a broker of its own: it creates and deletes families. With RESTART_BROKER, a command that restarts it, it also
// checks that a family in use survives that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import mqtt from 'mqtt';
import { MARK, Dynsec, createFamily, deleteFamily, env, listFamilies, listGroups } from './lib.mjs';
import { LimitError, SignUps, Unused } from './signups.mjs';

const DAY = 86_400_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = async (a, sub, opts = {}) => {
  const c = mqtt.connect(env.mqttUrl, { username: a.username, password: a.password, reconnectPeriod: 0 });
  await new Promise((res, rej) => { c.on('connect', res); c.on('error', rej); });
  await c.publishAsync(`${a.topic}/${sub}`, 'x', { qos: 1, ...opts });
  c.end(); await sleep(300);
};

test('against a broker', async (t) => {
  const ds = new Dynsec(); await ds.ready();
  const main = { id: 'main', ds }, brokers = { list: [main], main }, open = [];
  const signUps = (o) => { const s = new SignUps(brokers, o); open.push(s); return s; };
  const wipe = async () => { for (const a of [...await listFamilies(ds), ...await listGroups(ds)]) await deleteFamily(ds, a); };
  const forget = () => ds.run([{ command: 'deleteRole', rolename: 'signups' }], { allowErrors: ['not found'] });
  await wipe(); await forget();
  t.after(async () => { open.forEach((s) => s.close()); await wipe(); await forget(); ds.close(); });

  await t.test('no more than the total, also when many ask at once', async () => {
    const s = signUps({ total: 3 });
    const r = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => s.create(i % 2 ? 'group' : 'family', main)));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 3);
    assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason instanceof LimitError));
    assert.equal((await listFamilies(ds)).length + (await listGroups(ds)).length, 3);
    await s.create('family', main, false); // someone logged in to Home Assistant
    await wipe(); await forget();
  });
  await t.test("the day's count survives a restart of the registrar, and starts over the next day", async () => {
    const s = signUps({ perDay: 2 });
    await s.create('family', main); await s.create('family', main);
    await assert.rejects(s.create('family', main), LimitError);
    await assert.rejects(signUps({ perDay: 2 }).create('family', main), LimitError);
    await s.countToday(Date.now() + DAY);
    await wipe(); await forget();
  });
  await t.test('removes only accounts that were never used', async () => {
    const s = signUps(), u = main.unused;
    const never = await s.create('family', main), noGroup = await s.create('group', main);
    const synced = await s.create('family', main), radio = await s.create('family', main), group = await s.create('group', main);
    const home = await s.create('family', main, false), admin = await createFamily(ds);
    await say(synced, 'lykta/state', { retain: true });
    await say(radio, '2/e/Family/!a'); // sync turned off, so nothing is retained
    await say(group, 'r/abc', { retain: true });
    assert.deepEqual([...(await u.marked()).keys()].sort(), [never.username, noGroup.username].sort());
    assert.deepEqual(await u.reap(Date.now() + 6 * DAY), []);
    assert.deepEqual((await u.reap(Date.now() + 9 * DAY)).sort(), [never.username, noGroup.username].sort());
    assert.deepEqual((await listFamilies(ds)).sort(), [synced, radio, home, admin].map((a) => a.username).sort());
    assert.deepEqual(await listGroups(ds), [group.username]);
    await assert.rejects(say(never, 'x'));
    await say(synced, 'x');
    await wipe(); await forget();
  });
  await t.test('a restarted registrar still notices the first message, and removes nothing at its first look', async () => {
    const a = await signUps().create('family', main);
    main.unused.unwatch(a.username);
    const u = new Unused(ds);
    assert.deepEqual(await u.reap(Date.now() + 99 * DAY), []);
    await say(a, 'lykta/hello');
    assert.deepEqual(await u.reap(Date.now() + 99 * DAY), []);
    assert.ok((await listFamilies(ds)).includes(a.username));
    await wipe();
  });
  await t.test('a failed subscription is not taken for silence', async () => {
    const a = await signUps().create('family', main), u = new Unused(ds), real = ds.client.subscribeAsync;
    ds.client.subscribeAsync = async () => { throw new Error('no'); };
    await assert.rejects(u.sync()); await assert.rejects(u.reap(Date.now() + 99 * DAY));
    ds.client.subscribeAsync = real;
    assert.ok((await listFamilies(ds)).includes(a.username));
    await wipe();
  });
  await t.test('no trace is left of when a used or removed account was made', async () => {
    const [r] = await ds.run([{ command: 'listRoles', verbose: false, count: -1, offset: 0 }]);
    assert.deepEqual(r.data.roles.filter((x) => x.startsWith(MARK)), []);
  });
  await t.test('a restarted broker', { skip: !process.env.RESTART_BROKER }, async () => {
    const s = signUps(), used = await s.create('family', main), later = await s.create('family', main);
    const never = await s.create('family', main), u = main.unused;
    await say(used, 'lykta/state', { retain: true });
    execSync(process.env.RESTART_BROKER, { stdio: 'ignore' }); // forgets everything retained
    await sleep(4000); await ds.ready();
    await say(later, 'lykta/state', { retain: true });
    assert.deepEqual(await u.reap(Date.now() + 99 * DAY), [never.username]);
    assert.deepEqual((await listFamilies(ds)).sort(), [used.username, later.username].sort());
  });
});
