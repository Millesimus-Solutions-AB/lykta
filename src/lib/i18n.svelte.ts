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
	return p ? s.replace(/\{(\w+)\}/g, (m, k) => (k in p ? String(p[k]) : m)) : s;
}

/** Translate English text into the current language. */
export function t(s: string, p?: Record<string, unknown>) {
	const d = DICTS[i18n.lang];
	return fill((d && d[s]) || s, p);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Like t(), for {@html}: escapes everything and turns **this** into bold. */
export function tb(s: string, p?: Record<string, unknown>) {
	const d = DICTS[i18n.lang];
	const safe = p ? Object.fromEntries(Object.entries(p).map(([k, v]) => [k, esc(String(v))])) : undefined;
	return fill(esc((d && d[s]) || s), safe).replace(/\*\*(.+?)\*\*/g, '<b class="text-foreground">$1</b>');
}
