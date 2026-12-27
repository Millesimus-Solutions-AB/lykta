<script lang="ts">
	/* Add a tracker, gateway or parent's radio to an existing family (from Settings). */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { guessRegion, REGION_LABELS, GATEWAY_MQTT, serverInfo } from '#lib/setup.svelte.js';
	import RadioSetup from './RadioSetup.svelte';
	import type { SetupResult } from './RadioSetup.svelte';
	import GatewayLocation from './GatewayLocation.svelte';
	import PasswordInput from './PasswordInput.svelte';
	let gatewayAt = $state<{ lat: number; lon: number } | null>(null);
	import ManualSetup from './ManualSetup.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { KINDS as WHAT, KIND_LIST, type Kind } from '#lib/kinds.js';

	let { open = $bindable(false) }: { open: boolean } = $props();

	let kind = $state<'tracker' | 'gateway' | 'radio'>('tracker');
	let name = $state('');
	let what = $state<Kind>('person');
	let profile = $state<'battery' | 'longlife' | 'twoway'>('battery');
	let ssid = $state('');
	let wifiPass = $state('');
	let manual = $state(false);
	let doneMsg = $state('');

	const p = $derived(app.profile as any);
	const ch = $derived(p?.kind === 'mqtt' ? p.channels.find((c: any) => c.key) : null);
	let region = $state(guessRegion());
	$effect(() => {
		if (p?.family?.region) region = p.family.region;
	});
	const family = $derived(ch ? { name: ch.name, psk: M.b64decode(ch.key), region, preset: p.family?.preset ?? 0, channelNum: p.family?.channelNum ?? 0 } : null);
	const link = $derived(family ? M.channelUrl(family) : '');
	let gw = $state({ address: GATEWAY_MQTT, tls: /:8883$/.test(GATEWAY_MQTT) });
	serverInfo().then((i) => i?.gateway && (gw = i.gateway));
	const mqtt = $derived(p?.kind === 'mqtt' ? { address: gw.address, username: p.username || '', password: p.password || '', root: p.topic, tls: gw.tls } : undefined);
	const KINDS = { tracker: 'Tracker', gateway: 'Home gateway', radio: 'Handheld radio (for a parent)' };

	function done(r: SetupResult) {
		const key = r.publicKey ? { public_key: r.publicKey } : {};
		if (kind === 'tracker') {
			app.tracker.node(r.id);
			app.tracker.edit(r.id, { tracked: true, alias: name.trim() || r.name, kind: what, profile, admin_keys: r.adminKeys, ...key });
		} else if (kind === 'radio') {
			// A parent's own radio: trackers set up from now on (from this device) accept setting changes sent through it.
			app.tracker.node(r.id);
			app.tracker.edit(r.id, key);
			if (r.publicKey) app.tracker.trustRadio({ id: r.id, name: r.name, key: r.publicKey });
		} else {
			app.tracker.node(r.id);
			// A new family's first Home is where the gateway stands (kept if Home already exists).
			if (gatewayAt) app.tracker.seedHome(t('Home'), gatewayAt.lat, gatewayAt.lon);
		}
		app.refresh();
		doneMsg = t("{name} is set up. It will appear once it's back online.", { name: r.name });
		name = '';
	}
</script>

<Dialog.Root bind:open onOpenChange={(o) => { if (!o) { doneMsg = ''; manual = false; } }}>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{t('Set up another radio')}</Dialog.Title>
			<Dialog.Description>{t('Puts the radio on your family channel with the right settings. No Meshtastic app needed.')}</Dialog.Description>
		</Dialog.Header>
		{#if !family}
			<p class="text-muted-foreground text-sm">{t('This needs a family channel. It\'s available when you\'re connected through your server or a setup link.')}</p>
		{:else}
			<div class="grid gap-4">
				<div class="grid grid-cols-2 gap-3">
					<div class="grid gap-1.5">
						<Label>{t('This radio is a…')}</Label>
						<Select.Root type="single" bind:value={kind}>
							<Select.Trigger class="w-full">{t(KINDS[kind])}</Select.Trigger>
							<Select.Content>{#each Object.entries(KINDS) as [v, l]}<Select.Item value={v} label={t(l)} />{/each}</Select.Content>
						</Select.Root>
					</div>
					<div class="grid gap-1.5">
						<Label>{t('Region')}</Label>
						<Select.Root type="single" value={String(region)} onValueChange={(v) => (region = +v)}>
							<Select.Trigger class="w-full">{t(REGION_LABELS[region])}</Select.Trigger>
							<Select.Content>{#each Object.entries(REGION_LABELS) as [v, l]}<Select.Item value={v} label={t(l)} />{/each}</Select.Content>
						</Select.Root>
					</div>
				</div>
				{#if kind === 'radio'}
					<p class="text-muted-foreground text-xs">{t('Trackers set up from this device after this accept setting changes sent through this radio, so you can switch their battery profile without fetching them.')}</p>
				{/if}
				{#if kind === 'tracker'}
					<div class="grid gap-1.5">
						<Label>{t('What will it track?')}</Label>
						<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
							{#each KIND_LIST as k}
								{@const K = WHAT[k].icon}
								<button
									class="flex flex-col items-center gap-1 rounded-lg border p-2 text-xs {what === k ? 'border-primary ring-primary/30 ring-2' : ''}"
									onclick={() => (what = k)}
									aria-pressed={what === k}
								>
									<K class="size-4" />{WHAT[k].label}
								</button>
							{/each}
						</div>
					</div>
				{/if}
				{#if kind !== 'gateway'}
					<div class="grid gap-1.5">
						<Label for="rn">{t('Name')}</Label>
						<Input id="rn" bind:value={name} placeholder={kind === 'tracker' ? WHAT[what].placeholder : t('e.g. Mum')} />
					</div>
				{/if}
				{#if kind === 'tracker'}
					<fieldset class="grid gap-1 text-sm">
						<legend class="mb-1 font-medium">{t('Battery and updates')}</legend>
						<label class="flex items-center gap-2"><input type="radio" bind:group={profile} value="battery" class="size-4" />{t('Battery saver: about every minute, a day or two per charge')}</label>
						<label class="flex items-center gap-2"><input type="radio" bind:group={profile} value="longlife" class="size-4" />{t('Long life: about every 5 minutes, several days per charge')}</label>
						<label class="flex items-center gap-2"><input type="radio" bind:group={profile} value="twoway" class="size-4" />{t('Two-way (messages and "where are you?"); uses more battery')}</label>
					</fieldset>
				{/if}
				{#if kind === 'gateway'}
					<div class="grid grid-cols-2 gap-3">
						<div class="grid gap-1.5"><Label for="as">{t('WiFi name')}</Label><Input id="as" bind:value={ssid} autocomplete="off" /></div>
						<div class="grid gap-1.5"><Label for="ap">{t('WiFi password')}</Label><PasswordInput id="ap" bind:value={wifiPass} /></div>
					</div>
					{#if !manual}<GatewayLocation bind:value={gatewayAt} />{/if}
				{/if}
				{#if doneMsg}<p class="text-success text-sm">{doneMsg}</p>{/if}
				{#if manual}
					<ManualSetup {link} kind={kind === 'gateway' ? 'gateway' : 'tracker'} {mqtt} psk={family?.psk} />
				{:else}
					{#key kind}
						<RadioSetup
							{kind}
							{family}
							name={kind === 'gateway' ? t('Home gateway') : name}
							profile={kind === 'tracker' ? profile : undefined}
							adminKeys={kind === 'tracker' ? app.tracker.adminKeys() : []}
							{mqtt}
							wifi={kind === 'gateway' ? { ssid, password: wifiPass } : undefined}
							fixedPosition={kind === 'gateway' ? gatewayAt : null}
							disabled={kind === 'gateway' ? !ssid.trim() : !name.trim()}
							onDone={done}
						/>
					{/key}
					<button class="text-muted-foreground w-fit text-xs underline" onclick={() => (manual = true)}>{t('Use the Meshtastic app instead')}</button>
				{/if}
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
