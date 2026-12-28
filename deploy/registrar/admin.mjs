// Admin CLI:  docker compose exec registrar node admin.mjs <list|add [name]|remove <name>|reset <name>>
// With extra brokers (BROKERS in .env): list shows every broker, add uses the least busy one (or --broker <id>),
// remove and reset find the family wherever it is.
import { createFamily, deleteFamily, listFamilies, listGroups, resetPassword } from './lib.mjs';
import { Brokers } from './brokers.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--broker');
const want = at >= 0 ? args.splice(at, 2)[1] : null;
const [cmd, arg] = args;
const brokers = new Brokers();
const where = (b) => (brokers.list.length > 1 ? `Broker:   ${b.id}  (browsers ${b.browser}, gateway ${b.gateway.address})\n` : '');
try {
  await Promise.all(brokers.list.map((b) => b.ds.ready().catch(() => {})));
  await brokers.refresh();
  if (cmd === 'list') {
    for (const b of brokers.list) {
      const fams = await listFamilies(b.ds).catch(() => null);
      if (brokers.list.length > 1) console.log(`# ${b.id}: ${fams ? `${fams.length} families` : 'not reachable'}`);
      if (fams) console.log(fams.length ? fams.join('\n') : '(no families)');
      const groups = fams ? await listGroups(b.ds) : [];
      if (groups.length) console.log(`# groups\n${groups.join('\n')}`);
    }
  } else if (cmd === 'add') {
    const b = want ? brokers.list.find((x) => x.id === want) : brokers.pick();
    if (!b) throw new Error(`No broker called ${want}`);
    const f = await createFamily(b.ds, { slug: arg || undefined });
    console.log(`${where(b)}Topic:    ${f.topic}\nUsername: ${f.username}\nPassword: ${f.password}`);
  } else if (cmd === 'remove' && arg) {
    const b = await brokers.find(arg);
    if (!b) throw new Error(`No family called ${arg}`);
    await deleteFamily(b.ds, arg);
    console.log(`Removed ${arg}. Its radios and devices can no longer connect.`);
  } else if (cmd === 'reset' && arg?.startsWith('grp-')) {
    throw new Error('Remove the group and let its members make a new one instead: its link also holds its key.');
  } else if (cmd === 'reset' && arg) {
    const b = await brokers.find(arg);
    if (!b) throw new Error(`No family called ${arg}`);
    const f = await resetPassword(b.ds, arg);
    console.log(`${where(b)}New password for ${f.username}: ${f.password}\nUpdate the home gateway and share a new setup link.`);
  } else {
    console.log('Usage: node admin.mjs list | add [name] [--broker <id>] | remove <name> | reset <name>');
    process.exitCode = 2;
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  brokers.close();
}
