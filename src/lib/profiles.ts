/* The tracker profiles as the family sees them (the radio settings behind them are TRACKER_PROFILES in radio.js). */
import { everySecs } from './mesh/radio.js';
import { t } from './i18n.svelte.js';
import BatteryFull from '@lucide/svelte/icons/battery-full';
import BatteryPlus from '@lucide/svelte/icons/battery-plus';
import Zap from '@lucide/svelte/icons/zap';
import Search from '@lucide/svelte/icons/search';

export type ProfileId = 'battery' | 'longlife' | 'twoway' | 'search' | `every:${number}`;

export const PROFILE_LIST = [
	{ id: 'battery', icon: BatteryFull, label: 'Battery saver', hint: 'Updates about every minute while moving. Lasts a day or two per charge.' },
	{ id: 'longlife', icon: BatteryPlus, label: 'Long life', hint: 'Updates about every 5 minutes while moving. Aims for several days per charge.' },
	{ id: 'twoway', icon: Zap, label: 'Responsive', hint: 'Every 30 s while moving, and quick to answer "where are you?". Charge nightly.' }
] as const;

/** For a search (lost pet, missing bike): only switched to from the search banner, and back again afterwards. */
export const SEARCH_PROFILE = { id: 'search', icon: Search, label: 'Search', hint: 'A position every 30 s while moving and every minute when still, GPS always on. Drains the battery in hours.' } as const;

/** A time between positions that the family chose. */
export { everySecs };
export const EVERY_CHOICES = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440].map((m) => m * 60);
export const everyId = (secs: number): ProfileId => `every:${secs}`;
export const timeText = (secs: number) => (secs < 3600 ? t('{m} min', { m: Math.round(secs / 60) }) : t('{h} h', { h: Math.round(secs / 360) / 10 }));
/** What a profile is called, or null if Lykta doesn't know which one the tracker has. */
export const profileLabel = (id: string | null | undefined) =>
	everySecs(id) ? t('a position every {time}', { time: timeText(everySecs(id)) }) : profileOf(id) ? t(profileOf(id)!.label) : null;

export const profileOf = (id: string | null | undefined) => [...PROFILE_LIST, SEARCH_PROFILE].find((p) => p.id === id) ?? null;
