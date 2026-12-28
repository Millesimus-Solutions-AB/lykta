// Talks to Mosquitto's dynamic-security plugin: one broker account per family, limited to its own topic.
import mqtt from 'mqtt';
import crypto from 'node:crypto';

const CONTROL = '$CONTROL/dynamic-security/v1';

export const env = {
  mqttUrl: process.env.MQTT_URL || 'mqtt://mosquitto:1884',
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  topicPrefix: process.env.TOPIC_PREFIX || 'msh/fam/',
  groupPrefix: process.env.GROUP_PREFIX || 'msh/grp/',
};

export class Dynsec {
  constructor({ url = env.mqttUrl, username = env.adminUser, password = env.adminPassword } = {}) {
    if (!password) throw new Error('ADMIN_PASSWORD is not set');
    this.pending = new Map();
    this.connected = false;
    this.lastConnected = Date.now();
    this.client = mqtt.connect(url, {
      username, password,
      clientId: `registrar-${crypto.randomBytes(4).toString('hex')}`,
      reconnectPeriod: 2000, connectTimeout: 10000, keepalive: 30,
    });
    this.client.on('connect', () => {
      this.connected = true;
      this.lastConnected = Date.now();
      this.client.subscribe(`${CONTROL}/response`);
    });
    this.client.on('close', () => { if (this.connected) this.lastConnected = Date.now(); this.connected = false; });
    this.client.on('error', (e) => console.error('mqtt:', e.message));
    this.client.on('message', (topic, buf) => {
      if (topic !== `${CONTROL}/response`) return; // see catchup.mjs
      let msg; try { msg = JSON.parse(buf.toString()); } catch { return; }
      for (const r of msg.responses || []) {
        const p = this.pending.get(r.correlationData);
        if (p) { this.pending.delete(r.correlationData); p(r); }
      }
    });
  }

  ready(timeoutMs = 15000) {
    if (this.connected) return Promise.resolve();
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('Broker not reachable')), timeoutMs);
      this.client.once('connect', () => { clearTimeout(t); setTimeout(res, 100); });
    });
  }

  /** Run commands in order; resolves with their responses, rejects on the first error. */
  async run(commands, { allowErrors = [] } = {}) {
    await this.ready();
    const ids = commands.map(() => crypto.randomUUID());
    const waits = ids.map((id) => new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error('Broker did not answer')); }, 8000);
      this.pending.set(id, (r) => { clearTimeout(t); res(r); });
    }));
    this.client.publish(CONTROL, JSON.stringify({ commands: commands.map((c, i) => ({ ...c, correlationData: ids[i] })) }), { qos: 1 });
    const out = await Promise.all(waits);
    for (const r of out) if (r.error && !allowErrors.some((a) => r.error.includes(a))) throw new Error(`${r.command}: ${r.error}`);
    return out;
  }

  close() { this.client.end(true); }
}

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no look-alikes (l/1, o/0)
export const randomSlug = (n = 10) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % 32]).join('');
// 24 characters (144 bits). Meshtastic keeps at most 31 for the MQTT password, and a radio silently drops ALL its MQTT
// settings if it gets a longer one.
export const randomPassword = () => crypto.randomBytes(18).toString('base64url');
export const validSlug = (s) => /^[a-z0-9][a-z0-9-]{3,40}$/.test(s);

// Groups (families lending each other their gateways) are accounts of their own, so families stay isolated from each
// other and the broker isn't told which families are in a group. Their names start with grp-, which families' can't.
const GROUP = 'grp-';
const isGroup = (name) => name.startsWith(GROUP);
const roleOf = (name) => (isGroup(name) ? name : `fam-${name}`);

/** Role that marks a new account until it is used. Its description is the day the account was made (signups.mjs). */
export const MARK = 'new-';

/** Create a family account. Its username is the slug; it can only use <prefix><slug>/#. */
export async function createFamily(ds, { slug = randomSlug(), mark = null } = {}) {
  if (!validSlug(slug) || isGroup(slug)) throw new Error('Invalid name');
  return createAccount(ds, slug, `${env.topicPrefix}${slug}`, { extra: [passOn()], mark });
}

/** A family's gateway passes packets on to its group through its own login (it can only hold one connection), so
 * families may send, but not listen, to groups' packet topics. Group names are random and what is sent is sealed with
 * the group's key, so this doesn't open groups to others, and the server isn't told who belongs to which. */
const passOn = () => ({ acltype: 'publishClientSend', topic: `${env.groupPrefix}+/p`, priority: 0, allow: true });

/** Give families created before groups existed the same permission. */
export async function upgradeFamilies(ds) {
  for (const slug of await listFamilies(ds)) {
    await ds.run([{ command: 'addRoleACL', rolename: roleOf(slug), ...passOn() }], { allowErrors: ['already exists'] });
  }
}

/** Create a group account, limited to <group prefix><random name>/#. */
export async function createGroup(ds, { mark = null } = {}) {
  const slug = randomSlug(12);
  return createAccount(ds, GROUP + slug, `${env.groupPrefix}${slug}`, { mark });
}

async function createAccount(ds, username, topic, { extra = [], mark }) {
  const password = randomPassword();
  const rolename = roleOf(username);
  const acls = ['publishClientSend', 'publishClientReceive', 'subscribePattern', 'unsubscribePattern']
    .map((acltype) => ({ acltype, topic: `${topic}/#`, priority: 0, allow: true }));
  if (mark) await ds.run([{ command: 'createRole', rolename: MARK + username, textdescription: mark }]);
  await ds.run([{ command: 'createRole', rolename, acls: [...acls, ...extra] }]);
  try {
    await ds.run([{ command: 'createClient', username, password, roles: [{ rolename }] }]);
  } catch (e) {
    await ds.run([{ command: 'deleteRole', rolename }], { allowErrors: ['not found'] }).catch(() => {});
    throw e;
  }
  return { topic, username, password };
}

/** Delete a family or group account. */
export async function deleteFamily(ds, slug) {
  await ds.run([
    { command: 'deleteClient', username: slug },
    { command: 'deleteRole', rolename: roleOf(slug) },
    { command: 'deleteRole', rolename: MARK + slug },
  ], { allowErrors: ['not found'] });
}

async function listAccounts(ds) {
  const [r] = await ds.run([{ command: 'listClients', verbose: false, count: -1, offset: 0 }]);
  return (r.data?.clients || []).filter((u) => u !== env.adminUser);
}
export const listFamilies = async (ds) => (await listAccounts(ds)).filter((u) => !isGroup(u));
export const listGroups = async (ds) => (await listAccounts(ds)).filter(isGroup);

/** New password for a family (e.g. after a setup link leaked). Radios and devices then need the new one. */
export async function resetPassword(ds, slug) {
  const password = randomPassword();
  await ds.run([{ command: 'setClientPassword', username: slug, password }]);
  return { topic: `${env.topicPrefix}${slug}`, username: slug, password };
}
