/* Languages. Text in the code is written in English and doubles as the lookup key, so a missing translation simply
 * shows the English text. Values go in {braces}: t('{name} left {place}', { name, place }).
 * Add a language: create i18n/<code>.ts with the same keys as sv.ts and list it in LANGS and DICTS. */
import sv from './i18n/sv.js';

export const LANGS = { en: 'English', sv: 'Svenska' } as const;
export type Lang = keyof typeof LANGS;
const DICTS: Record<Lang, Record<string, string> | null> = { en: null, sv };
/** Date and time conventions per language. Both use the Swedish style (24-hour clock, "5 Dec"). */
const LOCALES: Record<Lang, string> = { en: 'en-SE', sv: 'sv-SE' };
const KEY = 'lykta:lang';

function initial(): Lang {
	if (typeof localStorage === 'undefined') return 'en';
	const saved = localStorage.getItem(KEY);
	if (saved && saved in LANGS) return saved as Lang;
	const prefs = typeof navigator === 'undefined' ? [] : navigator.languages || [navigator.language];
	for (const p of prefs) {
		const code = p.slice(0, 2).toLowerCase();
		if (code in LANGS) return code as Lang;
		if (['nb', 'nn', 'no', 'da'].includes(code)) return 'sv'; // Scandinavians read Swedish more easily than English
	}
	return 'en';
}

class I18n {
	lang = $state<Lang>(initial());
	get locale() {
		return LOCALES[this.lang];
	}
	set(lang: Lang) {
		this.lang = lang;
		localStorage.setItem(KEY, lang);
		document.documentElement.lang = lang;
	}
}
export const i18n = new I18n();
if (typeof document !== 'undefined') document.documentElement.lang = i18n.lang;

function fill(s: string, p?: Record<string, unknown>) {
	// Swedish genitive: "Ediths spårare", but "Lukas spårare".
	if (p && i18n.lang === 'sv') s = s.replace(/\{(\w+)\}s(?=\s)/g, (m, k) => (/[sxz]$/i.test(String(p[k] ?? '')) ? `{${k}}` : m));
	return p ? s.replace(/\{(\w+)\}/g, (m, k) => (k in p ? String(p[k]) : m)) : s;
}

/** Swedish bends place names in a sentence: "lämnade Skola" should be "lämnade skolan". Names not listed stay as typed. */
const PLACE_NAMES: Partial<Record<Lang, Record<string, string>>> = {
	sv: {
		hem: 'hemmet', hemma: 'hemmet', hemmet: 'hemmet', home: 'hemmet',
		skola: 'skolan', skolan: 'skolan', school: 'skolan', förskola: 'förskolan', förskolan: 'förskolan',
		jobb: 'jobbet', jobbet: 'jobbet', work: 'jobbet', träning: 'träningen', träningen: 'träningen'
	}
};
/** The translation to use, and its values. Texts about home can have a version of their own: "<key>|home". */
function pick(s: string, p?: Record<string, unknown>): [string, Record<string, unknown> | undefined] {
	const d = DICTS[i18n.lang], names = PLACE_NAMES[i18n.lang];
	if (!d) return [s, p];
	if (!names || !p || !(p.place || p.from)) return [d[s] || s, p];
	const bend = (x: unknown) => (typeof x === 'string' && names[x.trim().toLowerCase()]) || x;
	const q: Record<string, unknown> = { ...p };
	if ('place' in p) q.place = bend(p.place);
	if ('from' in p) q.from = bend(p.from);
	return [(q.place === names.home && d[s + '|home']) || d[s] || s, q];
}

/** Translate English text into the current language. */
export function t(s: string, p?: Record<string, unknown>) {
	return fill(...pick(s, p));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Like t(), for {@html}: escapes everything and turns **this** into bold. */
export function tb(s: string, p?: Record<string, unknown>) {
	const [text, values] = pick(s, p);
	const safe = values ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, esc(String(v))])) : undefined;
	return fill(esc(text), safe).replace(/\*\*(.+?)\*\*/g, '<b class="text-foreground">$1</b>');
}
