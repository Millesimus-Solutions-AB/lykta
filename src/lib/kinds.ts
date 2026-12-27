/* What a tracker is attached to. Changes icons, how movement is described and the suggested settings. */
import User from '@lucide/svelte/icons/user';
import PawPrint from '@lucide/svelte/icons/paw-print';
import Bike from '@lucide/svelte/icons/bike';
import Package from '@lucide/svelte/icons/package';
import { t } from './i18n.svelte.js';

export type Kind = 'person' | 'pet' | 'bike' | 'other';

export const KINDS: Record<Kind, { label: string; short: string; icon: any; emoji: string; placeholder: string; hint: string }> = {
	person: {
		icon: User, emoji: '',
		get label() { return t('Person'); }, get short() { return t('Person'); },
		get placeholder() { return t('e.g. Edith'); }, get hint() { return t('A child, a grandparent, yourself'); }
	},
	pet: {
		icon: PawPrint, emoji: '🐾',
		get label() { return t('Pet'); }, get short() { return t('Pet'); },
		get placeholder() { return t('e.g. Sigge'); }, get hint() { return t('A tracker on the collar or harness'); }
	},
	bike: {
		icon: Bike, emoji: '🚲',
		get label() { return t('Bike'); }, get short() { return t('Bike'); },
		get placeholder() { return t('e.g. Cargo bike'); }, get hint() { return t('Hidden on the bike; can alert when it moves'); }
	},
	other: {
		icon: Package, emoji: '📦',
		get label() { return t('Something else'); }, get short() { return t('Other'); },
		get placeholder() { return t('e.g. Car, boat, bag'); }, get hint() { return t('Anything that should stay where you left it'); }
	}
};

export const KIND_LIST = Object.keys(KINDS) as Kind[];
export const kindOf = (n: { kind?: string } | null | undefined): Kind => ((n?.kind as Kind) in KINDS ? (n!.kind as Kind) : 'person');

