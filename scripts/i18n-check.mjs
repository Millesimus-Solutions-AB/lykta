// Lists English texts that have no translation. Usage: node scripts/i18n-check.mjs [sv]
// Finds t('…') and tb('…') calls in src/, plus texts that are translated where they are shown (EXTRA below).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const lang = process.argv[2] || 'sv';
const files = [];
(function walk(d) {
	for (const f of readdirSync(d)) {
		const p = join(d, f);
		if (statSync(p).isDirectory()) { if (!p.includes('components/ui') && !p.endsWith('i18n')) walk(p); }
		else if (/\.(svelte|ts|js)$/.test(f)) files.push(p);
	}
})('src');

const keys = new Set();
const re = /\btb?\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g;
for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(re)) keys.add(eval(m[1]));

// Texts passed to t() through a variable (tables, statuses, messages from the radio code).
const EXTRA = JSON.parse(readFileSync('scripts/i18n-extra.json', 'utf8'));
for (const k of EXTRA) keys.add(k);

const src = readFileSync(`src/lib/i18n/${lang}.ts`, 'utf8');
const dict = new Function(src.replace(/^export default/m, 'return').replace(/ as Record<string, string>;?\s*$/, ''))();
const missing = [...keys].filter((k) => !(k in dict)).sort();
const unused = Object.keys(dict).filter((k) => !keys.has(k.replace(/\|home$/, ''))); // "…|home": the version used for home
for (const k of missing) console.log(JSON.stringify(k));
console.error(`${keys.size} texts, ${missing.length} missing in ${lang}, ${unused.length} unused`);
if (unused.length) console.error('unused:', unused);
process.exit(missing.length ? 1 : 0);
