<script lang="ts">
	/* Switch a tracker's profile (battery saver / long life / responsive), either over the mesh through the parent's own
	   radio (remote admin, see radio.js) or by connecting to the tracker itself. */
	import { app } from '#lib/state.svelte.js';
	import { t } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { BleConn, SerialConn } from '#lib/mesh/connections.js';
	import { remoteSetProfile, ownPublicKey } from '#lib/mesh/radio.js';
	import { guessRegion } from '#lib/setup.svelte.js';
	import { PROFILE_LIST, profileOf, type ProfileId } from '#lib/profiles.js';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import { untrack } from 'svelte';
	import RadioSetup from './setup/RadioSetup.svelte';
	import type { SetupResult } from './setup/RadioSetup.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';
	import Usb from '@lucide/svelte/icons/usb';
	import Check from '@lucide/svelte/icons/check';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import RadioIcon from '@lucide/svelte/icons/radio';

	let {
		node,
		open = $bindable(false),
		profiles = PROFILE_LIST,
		preset = null,
		intro = ''
	}: { node: any; open?: boolean; profiles?: readonly any[]; preset?: ProfileId | null; intro?: string } = $props();

	let choice = $state<ProfileId>('battery');
	let how = $state<'remote' | 'direct'>('remote');
	let phase = $state<'idle' | 'connecting' | 'ready' | 'sending' | 'done' | 'error'>('idle');
	let error = $state('');
	let confirmed = $state(true);
	let progress = $state({ label: '', i: 0, n: 1 });
	let radio = $state<{ id: string; name: string; key: string | null } | null>(null);
	let conn: any = null;
	let ownConn = false; // a connection opened here (closed again), not the app's own

	const current = $derived(profileOf(node?.profile));
	const trusted = $derived<string[]>(node?.admin_keys ?? []);
	// The app itself may already be connected to a radio over Bluetooth/USB: use that one.
	const appRadio = $derived(app.conn?.myNum != null && app.conn?.config && app.conn?.canSend ? app.conn : null);
	const bleOk = BleConn.supported();
	const usbOk = SerialConn.supported();
	const notTrusted = $derived(!!(radio?.key && trusted.length && !trusted.includes(radio.key)));

	const p = $derived(app.profile as any);
	const ch = $derived(p?.kind === 'mqtt' ? p.channels.find((c: any) => c.key) : null);
	const family = $derived(
		ch ? { name: ch.name, psk: M.b64decode(ch.key), region: p.family?.region ?? guessRegion(), preset: p.family?.preset ?? 0, channelNum: p.family?.channelNum ?? 0 } : null
	);

	// Reset when opened (only `open` is tracked: the node changes when the new profile is saved).
	$effect(() => {
		if (!open) return void untrack(close);
		untrack(() => {
			choice = preset ?? (node?.profile as ProfileId) ?? 'battery';
			phase = 'idle';
			error = '';
			how = 'remote';
		});
		return untrack(holdUpdates); // never reload the page while talking to a radio (untracked: it updates state)
	});

	async function close() {
		if (conn && ownConn) await conn.stop?.().catch(() => {});
		conn = null;
		ownConn = false;
		radio = null;
	}

	function useRadio(c: any) {
		conn = c;
		radio = { id: M.nodeId(c.myNum), name: c.owner?.long_name || M.nodeId(c.myNum), key: ownPublicKey(c) };
		phase = 'ready';
	}

	async function connect(type: 'ble' | 'serial' | 'app') {
		error = '';
		if (type === 'app') return useRadio(appRadio);
		phase = 'connecting';
		try {
			const c = type === 'ble' ? new BleConn() : new SerialConn();
			conn = c;
			ownConn = true;
			await c.start();
			await c.ready();
			useRadio(c);
		} catch (e: any) {
			await close();
			phase = e?.name === 'NotFoundError' ? 'idle' : 'error';
			error = e?.name === 'NotFoundError' ? '' : e?.message || String(e);
		}
	}

	async function send() {
		error = '';
		phase = 'sending';
		try {
			const r = await (remoteSetProfile as any)(
				conn,
				{ num: parseInt(node.id.slice(1), 16), publicKey: node.public_key },
				choice,
				(label: string, i: number, n: number) => (progress = { label, i, n })
			);
			confirmed = r.confirmed;
			app.tracker.edit(node.id, { profile: choice });
			phase = 'done';
			await close();
		} catch (e: any) {
			phase = 'error';
			error = e?.message || String(e);
		}
	}

	function directDone(r: SetupResult) {
		if (r.id !== node.id) {
			// Another radio was picked in the browser's list: it is now set up as a tracker, but not this one.
			app.tracker.node(r.id);
			app.tracker.edit(r.id, { profile: choice, admin_keys: r.adminKeys, ...(r.publicKey ? { public_key: r.publicKey } : {}) });
			phase = 'error';
			error = t('That was another radio ({id}), not {name}. It now has these settings; connect to {name} to change it.', { id: r.id, name: node.name });
			return;
		}
		app.tracker.edit(node.id, { profile: choice, admin_keys: r.adminKeys, ...(r.publicKey ? { public_key: r.publicKey } : {}) });
		confirmed = true;
		phase = 'done';
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{t('Battery and updates for {name}', { name: node?.name ?? '' })}</Dialog.Title>
			<Dialog.Description>
				{current ? t('Now: {profile}', { profile: t(current.label) }) : t("Lykta doesn't know which profile it has now (it was set up before Lykta remembered it).")}
			</Dialog.Description>
		</Dialog.Header>

		{#if phase === 'done'}
			<div class="grid gap-2">
				<div class="text-success flex items-center gap-2 text-sm font-medium">
					<Check class="size-4" />{t('{name} now uses {profile}.', { name: node.name, profile: t(profileOf(choice)!.label) })}
				</div>
				<p class="text-muted-foreground text-xs">
					{confirmed
						? t('It restarts with the new settings and is silent for up to a minute.')
						: t("The tracker took the new settings but didn't confirm the last step before restarting. If it reports again as usual within a few minutes, all is well.")}
				</p>
				<Button variant="outline" class="w-fit" onclick={() => (open = false)}>{t('Close')}</Button>
			</div>
		{:else}
			<div class="grid gap-4">
				{#if intro}<p class="text-muted-foreground text-sm">{intro}</p>{/if}
				<div class="grid gap-2 {profiles.length > 1 ? 'sm:grid-cols-3' : ''}">
					{#each profiles as pr (pr.id)}
						<button
							class="rounded-lg border p-3 text-left text-sm {choice === pr.id ? 'border-primary ring-primary/30 ring-2' : ''}"
							aria-pressed={choice === pr.id}
							disabled={phase === 'sending'}
							onclick={() => (choice = pr.id)}
						>
							<div class="flex items-center gap-2 font-medium"><pr.icon class="size-4" />{t(pr.label)}</div>
							<p class="text-muted-foreground mt-1 text-xs">{t(pr.hint)}</p>
						</button>
					{/each}
				</div>

				<div class="grid grid-cols-2 gap-1 rounded-lg border p-1 text-sm" role="tablist">
					<button role="tab" aria-selected={how === 'remote'} class="rounded-md px-2 py-1.5 {how === 'remote' ? 'bg-muted font-medium' : ''}" disabled={phase === 'sending' || phase === 'connecting'} onclick={() => (how = 'remote')}>
						{t('Through my radio')}
					</button>
					<button role="tab" aria-selected={how === 'direct'} class="rounded-md px-2 py-1.5 {how === 'direct' ? 'bg-muted font-medium' : ''}" disabled={phase === 'sending' || phase === 'connecting'} onclick={() => { how = 'direct'; void close(); phase = 'idle'; }}>
						{t('With the tracker in hand')}
					</button>
				</div>

				{#if how === 'remote'}
					<p class="text-muted-foreground text-xs">
						{t("Lykta sends the change over the radio network from your own handheld radio. The tracker must be within its reach, directly or through another radio. It only accepts changes from the family's own radios.")}
					</p>
					{#if !trusted.length}
						<Alert.Root>
							<TriangleAlert />
							<Alert.Description>
								{t("Lykta hasn't recorded that this tracker accepts changes over the radio. That needs your radio added under Settings → Set up another radio → Handheld radio, and then this tracker set up once more (or use \"With the tracker in hand\").")}
							</Alert.Description>
						</Alert.Root>
					{/if}

					{#if phase === 'idle' || phase === 'connecting' || (phase === 'error' && !radio)}
						<div class="grid gap-2 sm:grid-cols-2">
							{#if appRadio}
								<Button size="lg" onclick={() => connect('app')}><RadioIcon />{t('Use the connected radio')}</Button>
							{:else}
								<Button size="lg" disabled={!bleOk || phase === 'connecting'} onclick={() => connect('ble')}>
									{#if phase === 'connecting'}<LoaderCircle class="animate-spin" />{:else}<Bluetooth />{/if}{t('Connect with Bluetooth')}
								</Button>
								<Button size="lg" variant="outline" disabled={!usbOk || phase === 'connecting'} onclick={() => connect('serial')}><Usb />{t('Connect with USB cable')}</Button>
							{/if}
						</div>
					{/if}

					{#if radio && (phase === 'ready' || phase === 'sending' || phase === 'error')}
						<div class="bg-muted/60 flex items-center gap-3 rounded-lg p-3">
							<RadioIcon class="text-muted-foreground size-5" />
							<div class="min-w-0 flex-1 text-sm">
								<div class="font-medium">{t('Connected to {name}', { name: radio.name })}</div>
								<div class="text-muted-foreground text-xs">{radio.id}</div>
							</div>
						</div>
						{#if !radio.key}
							<p class="text-destructive text-xs">{t('This radio runs firmware older than 2.5, which has no remote administration. Update it first.')}</p>
						{:else if notTrusted}
							<p class="text-warning text-xs">{t("The tracker wasn't set up to accept changes from this radio, so it will probably refuse.")}</p>
						{/if}
						{#if phase === 'sending'}
							<div class="grid gap-1.5">
								<Progress value={((progress.i + 1) / (progress.n + 1)) * 100} />
								<p class="text-muted-foreground text-xs">{t(progress.label)}… {t('Each step goes over the air and can take up to a minute.')}</p>
							</div>
						{:else}
							<Button size="lg" disabled={!radio.key} onclick={send}>{t('Switch to {profile}', { profile: t(profileOf(choice)!.label) })}</Button>
						{/if}
					{/if}

					{#if phase === 'error' && error}
						<Alert.Root variant="destructive">
							<TriangleAlert />
							<Alert.Title>{t("Couldn't change the tracker")}</Alert.Title>
							<Alert.Description>{t(error)}</Alert.Description>
						</Alert.Root>
					{/if}
				{:else if family}
					{#if phase === 'error' && error}
						<Alert.Root variant="destructive"><TriangleAlert /><Alert.Description>{error}</Alert.Description></Alert.Root>
					{/if}
					<p class="text-muted-foreground text-xs">
						{t('Connect to the tracker itself. This also lets it accept changes over the radio from now on, from the parent radios Lykta knows.')}
					</p>
					{#key choice}
						<RadioSetup
							kind="tracker"
							{family}
							profile={choice}
							adminKeys={app.tracker.adminKeys()}
							actionLabel={t('Switch to {profile}', { profile: t(profileOf(choice)!.label) })}
							onDone={directDone}
						/>
					{/key}
				{:else}
					<p class="text-muted-foreground text-sm">{t('This needs a family channel. It\'s available when you\'re connected through your server or a setup link.')}</p>
				{/if}
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
