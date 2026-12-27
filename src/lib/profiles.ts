/* The tracker profiles as the family sees them (the radio settings behind them are TRACKER_PROFILES in radio.js). */
import BatteryFull from '@lucide/svelte/icons/battery-full';
import BatteryPlus from '@lucide/svelte/icons/battery-plus';
import Zap from '@lucide/svelte/icons/zap';
import Search from '@lucide/svelte/icons/search';

export type ProfileId = 'battery' | 'longlife' | 'twoway' | 'search';

export const PROFILE_LIST = [
	{ id: 'battery', icon: BatteryFull, label: 'Battery saver', hint: 'Updates about every minute while moving. Lasts a day or two per charge.' },
	{ id: 'longlife', icon: BatteryPlus, label: 'Long life', hint: 'Updates about every 5 minutes while moving. Aims for several days per charge.' },
	{ id: 'twoway', icon: Zap, label: 'Responsive', hint: 'Every 30 s while moving, and quick to answer "where are you?". Charge nightly.' }
] as const;

/** For a search (lost pet, missing bike): only switched to from the search banner, and back again afterwards. */
export const SEARCH_PROFILE = { id: 'search', icon: Search, label: 'Search', hint: 'A position every 30 s while moving and every minute when still, GPS always on. Drains the battery in hours.' } as const;

export const profileOf = (id: string | null | undefined) => [...PROFILE_LIST, SEARCH_PROFILE].find((p) => p.id === id) ?? null;
