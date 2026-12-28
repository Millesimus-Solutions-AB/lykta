// Limits on new accounts, and removal of those that are never used, so that nobody can fill the broker with them.
// What has to survive a restart is kept in the broker's own account file, as roles that no account has:
//   signups          "2026-12-28 12": how many accounts were made that day
//   new-<account>    "2026-12-28": made that day through the open sign-up, and not used yet
// An account counts as used at its first message, whatever it is; its mark and date are then deleted. Only accounts that
// still have their mark are ever removed. "No retained message" would not do as a sign: the broker forgets those when it
// restarts, and a family with sync turned off never sends one. Accounts made by the admin or at home have no mark.
import { MARK, createFamily, createGroup, deleteFamily, env, listGroups, listFamilies } from './lib.mjs';

const DAY = 86_400_000;
const COUNTER = 'signups';
const today = (now) => new Date(now).toISOString().slice(0, 10);

export class LimitError extends Error {}

/** Notices when new accounts on one broker are used, and removes those that never are. */
export class Unused {
  constructor(ds, { days = +(process.env.UNUSED_DAYS || 7) } = {}) {
    Object.assign(this, { ds, days });
    this.waiting = new Map(); // account -> topic
    this.accounts = new Map(); // topic -> account
    this.busy = new Set();
    const depths = new Set([env.topicPrefix, env.groupPrefix].map((p) => p.split('/').length));
    ds.client.on('message', (topic) => {
      for (const n of depths) {
        const account = this.accounts.get(topic.split('/', n).join('/'));
        if (account) void this.used(account);
      }
    });
  }
  topic(account) { return account.startsWith('grp-') ? `${env.groupPrefix}${account.slice(4)}` : `${env.topicPrefix}${account}`; }

  /** Only new accounts are listened to, and only until their first message. Its content is not looked at. */
  async watch(account) {
    if (this.waiting.has(account)) return;
    const topic = this.topic(account);
    this.waiting.set(account, topic);
    this.accounts.set(topic, account);
    try { await this.ds.client.subscribeAsync(`${topic}/#`); } catch (e) {
      this.unwatch(account); // so that it isn't taken for unused: the next check tries again
      throw e;
    }
  }
  unwatch(account) {
    const topic = this.waiting.get(account);
    if (!topic) return;
    this.waiting.delete(account);
    this.accounts.delete(topic);
    this.ds.client.unsubscribe(`${topic}/#`);
  }
  async used(account) {
    if (this.busy.has(account)) return;
    this.busy.add(account);
    try {
      await this.ds.run([{ command: 'deleteRole', rolename: MARK + account }], { allowErrors: ['not found'] });
      this.unwatch(account);
    } catch (e) { console.error('new accounts:', e.message); } // still marked: the next message tries again
    this.busy.delete(account);
  }

  /** The marked accounts and the day they were made, from the broker (the admin script may have removed some). */
  async marked() {
    const [r] = await this.ds.run([{ command: 'listRoles', verbose: false, count: -1, offset: 0 }]);
    const roles = (r.data?.roles || []).filter((x) => x.startsWith(MARK)), out = new Map();
    for (let i = 0; i < roles.length; i += 50) { // the broker accepts at most 16 KB at a time
      const got = await this.ds.run(roles.slice(i, i + 50).map((rolename) => ({ command: 'getRole', rolename })), { allowErrors: ['not found'] });
      for (const { data } of got) if (data?.role) out.set(data.role.rolename.slice(MARK.length), Date.parse(data.role.textdescription));
    }
    return out;
  }

  /** Listen to all new accounts, also those from before a restart. */
  async sync() {
    const marked = await this.marked();
    for (const account of [...this.waiting.keys()]) if (!marked.has(account)) this.unwatch(account);
    for (const account of marked.keys()) await this.watch(account);
    return marked;
  }

  /** Remove accounts that have gone unused for the whole time. Returns their names. */
  async reap(now = Date.now()) {
    if (!(this.days > 0)) return [];
    const known = new Set(this.waiting.keys()), gone = [];
    for (const [account, made] of await this.sync()) {
      // Not listened to until now: its first message may be on its way. The day it was made is not counted, nor is a missing date.
      if (!known.has(account) || !this.waiting.has(account) || this.busy.has(account) || !(now - made >= (this.days + 1) * DAY)) continue;
      await deleteFamily(this.ds, account);
      this.unwatch(account);
      gone.push(account);
    }
    if (gone.length) console.log(`accounts removed because they were never used: ${gone.length}`);
    return gone;
  }
}

/** Creates accounts, within the limits. */
export class SignUps {
  constructor(brokers, { perDay = +(process.env.MAX_FAMILIES_PER_DAY || 200), total = +(process.env.MAX_FAMILIES_TOTAL || 2000) } = {}) {
    Object.assign(this, { brokers, perDay, total });
    this.main = brokers.main.ds;
    this.last = Promise.resolve();
    this.timers = [];
    for (const b of brokers.list) {
      b.unused = new Unused(b.ds);
      const check = () => { if (b.ds.connected) b.unused.reap().catch((e) => console.error(`new accounts on ${b.id}:`, e.message)); };
      b.ds.ready(60_000).then(() => b.unused.sync()).catch((e) => console.error(`new accounts on ${b.id}:`, e.message));
      this.timers.push(setInterval(check, 3600_000));
    }
    for (const t of this.timers) t.unref?.();
  }

  /** One at a time, so that many at once can't pass the limits together. */
  create(kind, b, limited = true) {
    const next = this.last.then(() => this.make(kind, b, limited));
    this.last = next.catch(() => {});
    return next;
  }
  async make(kind, b, limited) {
    if (limited) {
      if ((await this.count()) >= this.total) throw new LimitError('This server is full and takes no new families or groups.');
      await this.countToday();
    }
    const made = await (kind === 'group' ? createGroup : createFamily)(b.ds, { mark: limited ? today(Date.now()) : null });
    if (limited) await b.unused.watch(made.username).catch(() => {}); // else the next check does it
    return made;
  }

  /** Families and groups on all brokers. One that can't be reached counts as it did last. */
  async count() {
    const each = await Promise.all(this.brokers.list.map(async (b) => {
      if (b.ds.connected || b === this.brokers.main) b.accounts = (await listFamilies(b.ds)).length + (await listGroups(b.ds)).length;
      return b.accounts ?? b.families ?? 0;
    }));
    return each.reduce((a, n) => a + n, 0);
  }

  async countToday(now = Date.now()) {
    const day = today(now);
    await this.main.run([{ command: 'createRole', rolename: COUNTER, textdescription: `${day} 0` }], { allowErrors: ['already exists'] });
    const [r] = await this.main.run([{ command: 'getRole', rolename: COUNTER }]);
    const [last, n] = (r.data?.role?.textdescription || '').split(' ');
    const count = last === day ? +n || 0 : 0;
    if (count >= this.perDay) throw new LimitError('Too many new families or groups today. Try again tomorrow.');
    await this.main.run([{ command: 'modifyRole', rolename: COUNTER, textdescription: `${day} ${count + 1}` }]);
  }

  close() { for (const t of this.timers) clearInterval(t); }
}
