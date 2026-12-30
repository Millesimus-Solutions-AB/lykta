/* Times, distances, names and colours as they are shown. */
import { i18n, t } from './i18n.svelte.js';
import { everySecs } from './mesh/radio.js';
import { SILENT_S, staleAfter } from './mesh/tracker.js';

/** A date in the current language, Swedish style ("Sat, 5 Dec" / "lör 5 dec"; no period after the month). */
export const date = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(i18n.locale, o).replace(/\.$/, '');

export function ago(time: number | null | undefined, now: number) {
	if (!time) return t('never');
	const s = Math.max(0, Math.round(now - time));
	if (s < 10) return t('just now');
	if (s < 60) return t('{s} s ago', { s });
	const m = Math.floor(s / 60);
	if (m < 60) return t('{m} min ago', { m });
	const h = Math.floor(m / 60);
	if (h < 24) return t('{h} h {m} min ago', { h, m: m % 60 });
	return date(new Date(time * 1000), { day: 'numeric', month: 'short' });
}

export const clock = (time: number) => new Date(time * 1000).toLocaleTimeString(i18n.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Clock time, prefixed with the day when it isn't today ("yesterday 15:35"). */
export function when(time: number) {
	const d = new Date(time * 1000), today = new Date();
	if (d.toDateString() === today.toDateString()) return clock(time);
	const y = new Date();
	y.setDate(today.getDate() - 1);
	const day = d.toDateString() === y.toDateString() ? t('yesterday') : date(d, { weekday: 'short', day: 'numeric', month: 'short' });
	return `${day} ${clock(time)}`;
}

/** A time ahead: "15:00", "tomorrow 15:00" or "Thu 15:00". */
export function ahead(time: number) {
	const d = new Date(time * 1000), today = new Date();
	if (d.toDateString() === today.toDateString()) return clock(time);
	const tm = new Date();
	tm.setDate(today.getDate() + 1);
	const day = d.toDateString() === tm.toDateString() ? t('tomorrow') : date(d, { weekday: 'short' });
	return `${day} ${clock(time)}`;
}

/** "Edith", "Edith and Teo", "Edith, Teo and Rex". */
export const andList = (names: string[]) =>
	names.length < 3 ? names.join(t(' and ')) : `${names.slice(0, -1).join(', ')}${t(' and ')}${names[names.length - 1]}`;

/** The first two characters of a name, for the round markers. */
export const initials = (name: string) => [...name].slice(0, 2).join('').toUpperCase();

/** With one decimal, in the current language ("1.5" / "1,5"). */
export const dec1 = (x: number) => x.toLocaleString(i18n.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function dist(m: number | null | undefined) {
	if (m == null) return '–';
	return m < 950 ? `${Math.round(m / 10) * 10} m` : `${dec1(m / 1000)} km`;
}

export function dur(s: number) {
	s = Math.max(0, Math.round(s));
	if (s < 60) return '< 1 min';
	const m = Math.round(s / 60);
	if (m >= 48 * 60) return t('{n} days', { n: Math.floor(m / 1440) });
	return m < 60 ? `${m} min` : t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 });
}

export const kmh = (ms: number | null | undefined) => (ms == null ? '–' : `${ms * 3.6 < 10 ? dec1(ms * 3.6) : Math.round(ms * 3.6)} km/h`);

export function compass(deg: number | null | undefined) {
	if (deg == null) return '';
	return t(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]);
}

/** How long a tracker may be silent before it is shown as quiet (s): about two reports missed in a row. How often one
 * reports depends on its profile (TRACKER_PROFILES in mesh/radio.js), and standing still it is only every 10 minutes. */
function quietAfter(n: any) {
	const every = everySecs(n.profile); // a time the family chose
	if (every) return Math.max(n.zone != null ? 25 * 60 : 12 * 60, every * 1.2 + 120);
	if (n.zone != null) return 25 * 60;
	if ((n.speed ?? 0) <= 0.5) return 12 * 60;
	return ({ longlife: 12, twoway: 3, search: 3 }[n.profile as string] ?? 4) * 60;
}

/** Freshness of a position: 'fresh', 'aging' (quiet: reports are missing) or 'stale' (nothing for a long time). */
export function freshness(n: any, now: number) {
	if (n.stale) return 'stale';
	const age = now - (n.pos_time || 0);
	const alive = !everySecs(n.profile) || now - n.last_heard < SILENT_S;
	if (age < quietAfter(n) && alive) return 'fresh';
	return n.zone != null || age < staleAfter(n.profile) ? 'aging' : 'stale';
}

/** A tracker's colour on the map and its card: grey with a hint of its colour when quiet, darker grey when nothing has been heard for a long time. */
export const shownColor = (n: any, fresh: string) =>
	!n.pos_time || fresh === 'fresh' ? n.color : fresh === 'aging' ? hint(n.color) : '#71717a';

const rgb = (hex: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null);
/** 8 % of a colour in grey. */
const hint = (hex: string) => '#' + [0x90, 0x90, 0x96].map((g, i) => Math.round(g * 0.92 + (rgb(hex)?.[i] ?? g) * 0.08).toString(16).padStart(2, '0')).join('');

/** White or black, whichever is easier to read on a tracker's colour. White wins when it is clear enough (4.5:1). */
export function textOn(color: string) {
	const c = rgb(color)?.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return c && 1.05 / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] + 0.05) < 4.5 ? '#000' : '#fff';
}

/** For a quiet tracker: when it was last heard. The radio itself can be heard without having a GPS position. */
export function quietText(n: any, now: number) {
	const pos = ago(n.pos_time, now);
	return n.last_heard - n.pos_time > 120
		? t('Heard {ago}, but without a position. The map shows where it was {pos}.', { ago: ago(n.last_heard, now), pos })
		: t('Last heard {ago}. The map shows where it was then.', { ago: pos });
}

/** When positions come rarely: how old the position is, and that the tracker itself is alive. */
export function oldFixText(n: any, now: number) {
	const from = n.fix_time || n.pos_time;
	if (!from || !(n.fix_time || everySecs(n.profile)) || n.last_heard - from < 600) return '';
	return t('The tracker was heard {ago}. The position is from {pos}.', { ago: ago(n.last_heard, now), pos: when(from) });
}

/** How someone is moving. Trackers report about every 1–2 minutes while moving (battery saver), so this is an
 * average over the last few minutes, and it says "was" once the last position is older than a moving tracker
 * would normally send. */
export function movement(n: any, now: number) {
	const age = now - (n.fix_time || n.pos_time || 0);
	// Prefer the speed averaged over the recent path; fall back to the GPS speed of the last fix.
	const v = n.trip?.avg_speed ?? n.speed ?? 0;
	const what = n.kind || 'person';
	// Speeds in m/s. A walk is up to ~8 km/h, a bike up to ~27 km/h (a dog can run as fast as a bike).
	const kind =
		v < 0.5 ? null
		: what === 'pet' ? (v < 2.2 ? ['pet', 'Moving'] : v < 9 ? ['pet', 'Running'] : ['car', 'In a vehicle'])
		: what === 'bike' ? (v < 2.2 ? ['walk', 'Being walked'] : v < 9 ? ['bike', 'Being ridden'] : ['car', 'In a vehicle'])
		: what === 'other' ? (v < 7.5 ? ['move', 'Moving'] : ['car', 'In a vehicle'])
		: v < 2.2 ? ['walk', 'Walking'] : v < 7.5 ? ['bike', 'Cycling'] : ['car', 'In a vehicle'];
	const still = what === 'person' ? 'Stopped' : what === 'pet' ? 'Resting' : what === 'bike' ? 'Parked' : 'Still';
	if (!kind) return { mode: 'still', label: t(still), current: true };
	if (age <= 240) return { mode: kind[0], label: t(kind[1]), current: true };
	const min = Math.floor(age / 60); // like ago()
	return { mode: kind[0], label: t(`Was ${kind[1].toLowerCase()} {min} min ago`, { min }), current: false };
}

/** An activity entry in the current language. New entries carry a template and values; older ones only English text. */
export function eventText(ev: { text: string; tpl?: string; args?: Record<string, any> }) {
	if (!ev.tpl) return ev.text;
	const a = { ...ev.args };
	if (a.dur_s != null) a.dur = dur(a.dur_s);
	if (a.at_s != null) a.time = ahead(a.at_s);
	if (a.place == null && ev.tpl.includes('{place}')) a.place = t('outside known places');
	return t(ev.tpl, a);
}
