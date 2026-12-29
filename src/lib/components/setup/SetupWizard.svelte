<script lang="ts">
	import { andList } from '#lib/format.js';
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { app } from '#lib/state.svelte.js';
	import { t, tb } from '#lib/i18n.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import {
		type FamilyDraft, type ServerInfo, newDraft, loadDraft, saveDraft, clearDraft, familyOpts, channelLink, backupText, downloadText,
		randomTopic, serverInfo, registerFamily, REGION_LABELS, PRESET_LABELS
	} from '#lib/setup.svelte.js';
	import RadioSetup from './RadioSetup.svelte';
	import { parseGroupLink } from '#lib/mesh/group.js';
	import type { SetupResult } from './RadioSetup.svelte';
	import type { ProfileId } from '#lib/profiles.js';
	import ProfileChoice from '#lib/components/ProfileChoice.svelte';
	import { catchUpHours, groupsWork } from '#lib/site.svelte.js';
	import CatchUpChoice from '#lib/components/CatchUpChoice.svelte';
	import NoGatewayNote from '#lib/components/NoGatewayNote.svelte';
	import GatewayLocation from './GatewayLocation.svelte';
	import PasswordInput from './PasswordInput.svelte';
	import { holdUpdates } from '#lib/updates.svelte.js';
	import ManualSetup from './ManualSetup.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Check from '@lucide/svelte/icons/check';
	import Lock from '@lucide/svelte/icons/lock';
	import Download from '@lucide/svelte/icons/download';
	import Plus from '@lucide/svelte/icons/plus';
	import History from '@lucide/svelte/icons/history';
	import House from '@lucide/svelte/icons/house';
	import Footprints from '@lucide/svelte/icons/footprints';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import { KINDS, KIND_LIST, type Kind } from '#lib/kinds.js';

	let { onExit }: { onExit: () => void } = $props();

	let d = $state<FamilyDraft>(newDraft());
	let page: HTMLElement | undefined = $state();
	let showAdvanced = $state(false);
	let manual = $state(false);
	let trackerName = $state('');
	let trackerKind = $state<Kind>('person');
	const kindInfo = $derived(KINDS[trackerKind]);
	let profile = $state<ProfileId>('battery');
	let addingTracker = $state(true);
	let wifiSsid = $state('');
	let wifiPass = $state('');
	let showServer = $state(false);
	let withoutGateway = $state(false); // asking whether to go on without one
	let starting = $state(false);
	let server = $state<ServerInfo | null>(null);
	let registering = $state(false);

	const STEPS = ['Family channel', 'Trackers', 'Home gateway', 'Start'];

	onMount(() => holdUpdates()); // no reload in the middle of the guide (typed WiFi details would be lost)
	onMount(async () => {
		server = await serverInfo();
		if (server?.gateway && !d.registered && d.step === 0) {
			d.gatewayMqtt = server.gateway.address;
			d.gatewayTls = server.gateway.tls;
		}
	});
	onMount(() => {
		const saved = loadDraft();
		if (saved) {
			d = saved;
			addingTracker = d.trackers.length === 0;
			if (d.step > 0) toast(t('Continuing your setup'), { description: t('Your family channel was kept, so radios you already set up still match.') });
		}
	});
	$effect(() => saveDraft($state.snapshot(d)));

	const family = $derived(familyOpts(d));
	const link = $derived(channelLink(d));
	const mqtt = $derived({ address: d.gatewayMqtt.replace(/^mqtts?:\/\//, ''), username: d.username, password: d.password, root: d.topic,
		tls: d.gatewayTls ?? /:8883$/.test(d.gatewayMqtt) });
	const nameBytes = $derived(new TextEncoder().encode(d.name).length);

	function go(step: number) {
		d.step = step;
		withoutGateway = false;
		manual = false;
		page?.scrollIntoView({ block: 'start' }); // the page around it scrolls, not the window
	}
	function renameChannel(v: string) {
		d.name = v;
		if (d.step === 0 && d.trackers.length === 0 && !d.registered) d.topic = randomTopic(v); // follows the name until radios are set up
	}
	/** Leaving step 1: on a Lykta server, create the family's own broker account (topic + login). */
	async function continueFromChannel() {
		if (server?.registration && !d.registered) {
			registering = true;
			try {
				const acc = await registerFamily();
				d.topic = acc.topic;
				d.username = acc.username;
				d.password = acc.password;
				// Larger installations spread families over several brokers: use the one this family was placed on.
				if (acc.broker) d.broker = acc.broker;
				if (acc.gateway?.address) { d.gatewayMqtt = acc.gateway.address; d.gatewayTls = acc.gateway.tls; }
				d.registered = true;
			} catch (e: any) {
				toast.error(t("Couldn't create your family on the server"), { description: t(e?.message || 'Check your connection and try again.') });
				return;
			} finally {
				registering = false;
			}
		}
		go(1);
	}
	function newKey() {
		d.psk = M.b64encode(M.randomPsk());
		toast(t('New key generated'));
	}
	function trackerDone(r: SetupResult) {
		d.trackers = [
			...d.trackers.filter((k) => k.id !== r.id),
			{ id: r.id, name: trackerName.trim() || r.name, kind: trackerKind, profile, publicKey: r.publicKey }
		];
		trackerName = '';
		addingTracker = false;
	}
	function gatewayDone(r: { id: string }) {
		d.gatewayId = r.id;
		d.noGateway = false;
	}
	/** Starting without a gateway: the group link is checked here, and joined once the map opens. */
	let groupText = $state('');
	let groupError = $state(false);
	function startWithoutGateway() {
		const link = groupText.trim() ? parseGroupLink(groupText) : null;
		if (groupText.trim() && !link) return void (groupError = true);
		d.group = link as any;
		d.noGateway = true;
		go(3);
	}
	let savedLink = false;
	function downloadBackup() {
		downloadText(`lykta-${d.name.toLowerCase().replace(/\W+/g, '-')}-setup.txt`, backupText(d));
		savedLink = true;
	}
	/** Simple unless the person setting up wants all the details (radios, battery, signal). */
	let view = $state<'simple' | 'detailed'>(app.view);

	async function start() {
		starting = true;
		app.setView(view);
		const ok = await app.connect({
			kind: 'mqtt', broker: d.broker, topic: d.topic, username: d.username, password: d.password,
			channels: [M.makeChannel(family.name, family.psk)],
			family: { region: d.region, preset: d.preset, channelNum: d.channelNum }
		} as any);
		starting = false;
		if (!ok) return;
		if (savedLink) app.markLinkSaved();
		if (d.catchUp && catchUpHours()) app.setCatchUp(true);
		for (const k of d.trackers.filter((k) => k.id.startsWith('!'))) {
			app.tracker.node(k.id);
			app.tracker.edit(k.id, {
				tracked: true, alias: k.name, kind: k.kind ?? 'person',
				...(k.profile ? { profile: k.profile } : {}), ...(k.publicKey ? { public_key: k.publicKey } : {})
			});
		}
		if (d.gatewayId?.startsWith('!')) {
			app.tracker.node(d.gatewayId).is_gateway = true;
			app.tracker.edit(d.gatewayId, { alias: t('Home gateway') });
		}
		if (d.noGateway && !d.gatewayId) {
			app.setChoseNoGateway();
			if (d.group) {
				app.joinGroup($state.snapshot(d.group));
				toast.success(t('You joined the group'));
			}
		}
		// The gateway's location is the family's first Home (and where the map opens).
		if (d.gatewayAt) app.tracker.seedHome(t('Home'), d.gatewayAt.lat, d.gatewayAt.lon);
		app.refresh();
		clearDraft();
	}
</script>

{#snippet viaLykta()}
	<button class="text-muted-foreground w-fit text-xs underline" onclick={() => (manual = false)}>{t('Let Lykta set up the radio instead')}</button>
{/snippet}

<div bind:this={page} class="phone-page sm:from-muted/40 sm:to-background bg-background flex min-h-dvh flex-col sm:bg-gradient-to-b sm:p-4">
	<div class="mx-auto flex w-full max-w-xl flex-1 flex-col sm:gap-4">
		<header
			class="bg-background/95 sticky top-0 z-20 border-b px-2 pt-[env(safe-area-inset-top)] backdrop-blur sm:static sm:border-0 sm:bg-transparent sm:px-0 sm:pt-0 sm:backdrop-blur-none"
		>
			<div class="flex h-12 items-center gap-2">
				<Button variant="ghost" size="sm" onclick={() => (d.step > 0 ? go(d.step - 1) : onExit())}><ArrowLeft />{t('Back')}</Button>
				<span class="text-muted-foreground ml-auto pr-2 text-sm sm:hidden">{t('Step {n} of {total}', { n: d.step + 1, total: STEPS.length })} · {t(STEPS[d.step])}</span>
				<ol class="ml-auto hidden items-center gap-1.5 sm:flex">
					{#each STEPS as s, i}
						<li class="flex items-center gap-1.5">
							<span
								class="grid size-6 place-items-center rounded-full text-xs font-semibold {i < d.step
									? 'bg-success text-white'
									: i === d.step
										? 'bg-primary text-primary-foreground'
										: 'bg-muted text-muted-foreground'}"
								title={t(s)}>{#if i < d.step}<Check class="size-3.5" />{:else}{i + 1}{/if}</span
							>
							{#if i < STEPS.length - 1}<span class="bg-border h-px w-4"></span>{/if}
						</li>
					{/each}
				</ol>
			</div>
			<div class="bg-muted -mx-2 h-0.5 sm:hidden">
				<div class="bg-primary h-full transition-[width] duration-300" style="width:{((d.step + 1) / STEPS.length) * 100}%"></div>
			</div>
		</header>

		<!-- STEP 1: family channel -->
		{#if d.step === 0}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-lg sm:text-xl">{t("Create your family's private channel")}</Card.Title>
					<Card.Description>
						{t("All your family's radios will share this encrypted channel. Only radios and devices that have its key can see where your trackers are, not other families and not the server.")}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4">
					<div class="grid gap-1.5">
						<Label for="cn">{t('Channel name')}</Label>
						<Input id="cn" value={d.name} oninput={(e) => renameChannel(e.currentTarget.value)} maxlength={11} />
						{#if nameBytes > 11}<p class="text-destructive text-xs">{t('Max 11 characters.')}</p>{/if}
					</div>
					<div class="grid gap-1.5">
						<Label>{t('Where do you live?')}</Label>
						<Select.Root type="single" value={String(d.region)} onValueChange={(v) => (d.region = +v)}>
							<Select.Trigger class="w-full">{t(REGION_LABELS[d.region])}</Select.Trigger>
							<Select.Content>
								{#each Object.entries(REGION_LABELS) as [v, label]}<Select.Item value={v} label={t(label)} />{/each}
							</Select.Content>
						</Select.Root>
						<p class="text-muted-foreground text-xs">{t('Sets the legal radio frequencies for your country.')}</p>
					</div>
					<div class="bg-muted/60 flex items-start gap-3 rounded-lg p-3 text-sm">
						<Lock class="text-success mt-0.5 size-4 shrink-0" />
						<div class="grid gap-0.5">
							<span>{t('A random 256-bit key was created on this device.')}</span>
							<button class="text-muted-foreground w-fit text-xs underline" onclick={newKey}>{t('Generate a new one')}</button>
						</div>
					</div>
					{#if showAdvanced}
						<div class="grid gap-3 rounded-lg border p-3">
							<div class="grid gap-1.5">
								<Label>{t('Radio speed (modem preset)')}</Label>
								<Select.Root type="single" value={String(d.preset)} onValueChange={(v) => (d.preset = +v)}>
									<Select.Trigger class="w-full">{t(PRESET_LABELS[d.preset])}</Select.Trigger>
									<Select.Content>
										{#each Object.entries(PRESET_LABELS) as [v, label]}<Select.Item value={v} label={t(label)} />{/each}
									</Select.Content>
								</Select.Root>
								<p class="text-muted-foreground text-xs">{t('Use the same as other Meshtastic users nearby so your radios help each other.')}</p>
							</div>
							<div class="grid grid-cols-2 gap-3">
								<div class="grid gap-1.5">
									<Label for="slot">{t('Frequency slot')}</Label>
									<Input id="slot" type="number" min="0" value={d.channelNum} oninput={(e) => (d.channelNum = +e.currentTarget.value || 0)} />
								</div>
								<div class="grid gap-1.5">
									<Label for="tp">{t('Root topic')}</Label>
									<Input id="tp" bind:value={d.topic} autocapitalize="none" disabled={d.registered || !!server?.registration} />
								</div>
							</div>
							<p class="text-muted-foreground text-xs">
								{t('Slot 0 = automatic. In Europe (868) everyone shares one frequency anyway. Elsewhere, agree on a slot with neighbouring families to share coverage.')}
							</p>
						</div>
					{:else}
						<button class="text-muted-foreground -mt-1 w-fit text-xs underline" onclick={() => (showAdvanced = true)}>{t('Advanced radio settings')}</button>
					{/if}
					<div class="phone-actions flex">
						<Button size="lg" class="w-full" disabled={!d.name.trim() || nameBytes > 11 || registering} onclick={continueFromChannel}>
							{registering ? t('Creating your family…') : t('Continue')}
						</Button>
					</div>
				</Card.Content>
			</Card.Root>

		<!-- STEP 2: tracker(s): on a person, a pet, a bike or anything else -->
		{:else if d.step === 1}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-lg sm:text-xl">{t('Set up a tracker')}</Card.Title>
					<Card.Description>
						{t('Turn the tracker on and keep it next to you. Lykta connects to it and sets everything up: channel, region, name and how often it reports its position.')}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4">
					{#each d.trackers as k, i (i)}
						{@const K = KINDS[k.kind ?? 'person'].icon}
						<div class="bg-muted/60 flex items-center gap-3 rounded-lg p-3 text-sm">
							<Check class="text-success size-4" />
							<K class="text-muted-foreground size-4" />
							<span class="flex-1"><b>{k.name}</b> <span class="text-muted-foreground">· {k.id || t('set up in the Meshtastic app')}</span></span>
						</div>
					{/each}

					{#if addingTracker}
						<div class="grid gap-1.5">
							<Label>{t('What will it track?')}</Label>
							<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
								{#each KIND_LIST as k}
									{@const K = KINDS[k].icon}
									<button
										class="flex flex-col items-center gap-1 rounded-lg border p-3 text-sm {trackerKind === k ? 'border-primary ring-primary/30 ring-2' : ''}"
										onclick={() => (trackerKind = k)}
										aria-pressed={trackerKind === k}
									>
										<K class="size-5" />{KINDS[k].label}
									</button>
								{/each}
							</div>
							<p class="text-muted-foreground text-xs">{kindInfo.hint}</p>
						</div>
						<div class="grid gap-1.5">
							<Label for="kn">{t('Name')}</Label>
							<Input id="kn" bind:value={trackerName} placeholder={kindInfo.placeholder} maxlength={30} />
						</div>
						<ProfileChoice bind:value={profile} kind={trackerKind} />
						{#if manual}
							<ManualSetup {link} kind="tracker" {profile} psk={family?.psk} />
							<Button variant="outline" disabled={!trackerName.trim()} onclick={() => { if (trackerName.trim()) { d.trackers = [...d.trackers, { id: '', name: trackerName.trim(), kind: trackerKind }]; trackerName = ''; addingTracker = false; } manual = false; }}>
								{trackerName.trim() ? t("I've done this in the Meshtastic app") : t('Enter a name first')}
							</Button>
							{@render viaLykta()}
						{:else}
							<RadioSetup
								kind="tracker"
								{family}
								name={trackerName}
								{profile}
								disabled={!trackerName.trim()}
								actionLabel={trackerName.trim() ? t('Make this the tracker for {name}', { name: trackerName.trim() }) : t('Enter a name first')}
								onDone={trackerDone}
							/>
							<button class="text-muted-foreground w-fit text-xs underline" onclick={() => (manual = true)}>
								{t("Can't connect? Use the Meshtastic app instead")}
							</button>
						{/if}
					{:else}
						<Button variant="outline" onclick={() => (addingTracker = true)}><Plus />{t('Set up another tracker')}</Button>
					{/if}

					<div class="phone-actions flex justify-end gap-2">
						{#if !d.trackers.length}<Button variant="ghost" onclick={() => go(2)}>{t('Skip for now')}</Button>{/if}
						<Button size="lg" disabled={!d.trackers.length} onclick={() => go(2)}>{t('Continue')}</Button>
					</div>
				</Card.Content>
			</Card.Root>

		<!-- STEP 3: home gateway -->
		{:else if d.step === 2}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-lg sm:text-xl">{t('Set up the home gateway')}</Card.Title>
					<Card.Description>
						{t('A radio with WiFi that stays at home, ideally high up near a window. It listens for the tracker and forwards its encrypted messages over the internet, so you can follow along from anywhere.')}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4">
					{#if d.gatewayId}
						<div class="bg-muted/60 flex items-center gap-3 rounded-lg p-3 text-sm">
							<Check class="text-success size-4" /><span>{d.gatewayId === 'manual' ? t('Gateway set up in the Meshtastic app.') : t('Gateway {id} is set up.', { id: d.gatewayId })}</span>
						</div>
					{:else if !withoutGateway}
						<div class="grid gap-3 sm:grid-cols-2">
							<div class="grid gap-1.5"><Label for="ws">{t('Home WiFi name')}</Label><Input id="ws" bind:value={wifiSsid} autocomplete="off" /></div>
							<div class="grid gap-1.5"><Label for="wp">{t('WiFi password')}</Label><PasswordInput id="wp" bind:value={wifiPass} /></div>
						</div>
						<p class="text-muted-foreground -mt-2 text-xs">{t("Sent straight to the radio; Lykta doesn't store it.")}</p>
						{#if showServer}
							<div class="grid gap-3 rounded-lg border p-3">
								<div class="grid gap-1.5"><Label for="gm">{t('Server (for the gateway)')}</Label><Input id="gm" bind:value={d.gatewayMqtt} /></div>
								<div class="grid gap-1.5"><Label for="bw">{t('Server (for this app, WebSocket)')}</Label><Input id="bw" bind:value={d.broker} /></div>
								<div class="grid grid-cols-2 gap-3">
									<div class="grid gap-1.5"><Label for="bu">{t('Username')}</Label><Input id="bu" bind:value={d.username} autocomplete="off" /></div>
									<div class="grid gap-1.5"><Label for="bp">{t('Password')}</Label><Input id="bp" type="password" bind:value={d.password} autocomplete="off" /></div>
								</div>
							</div>
						{:else}
							<button class="text-muted-foreground -mt-1 w-fit text-xs underline" onclick={() => (showServer = true)}>
								{t('Server settings ({host})', { host: d.gatewayMqtt })}
							</button>
						{/if}
						{#if manual}
							<ManualSetup {link} kind="gateway" {mqtt} psk={family?.psk} />
							<Button variant="outline" onclick={() => { d.gatewayId = 'manual'; manual = false; }}>{t("I've done this in the Meshtastic app")}</Button>
							{@render viaLykta()}
						{:else}
							<GatewayLocation bind:value={d.gatewayAt} />
							<RadioSetup
								kind="gateway"
								{family}
								name={t('Home gateway')}
								{mqtt}
								wifi={{ ssid: wifiSsid, password: wifiPass }}
								fixedPosition={d.gatewayAt}
								disabled={!wifiSsid.trim()}
								actionLabel={wifiSsid.trim() ? t('Make this the home gateway') : t('Enter your WiFi name first')}
								onDone={gatewayDone}
							/>
							<button class="text-muted-foreground w-fit text-xs underline" onclick={() => (manual = true)}>
								{t("Can't connect, or using Ethernet? Use the Meshtastic app instead")}
							</button>
						{/if}
					{/if}
					{#if withoutGateway}
						<NoGatewayNote />
						{#if groupsWork()}
						<p class="text-muted-foreground text-sm">{t('To see your trackers, join a group with families that have a gateway. You can add your own at any time under Settings.')}</p>
						<div class="grid gap-1.5">
							<Label for="grp">{t('Group link from another family')}</Label>
							<Input id="grp" bind:value={groupText} oninput={() => (groupError = false)} autocomplete="off" aria-invalid={groupError} placeholder={t('Paste it here, if you have one')} />
							{#if groupError}
								<p class="text-destructive text-xs">{t("That isn't a valid group link")}</p>
							{:else if groupText.trim()}
								<p class="text-muted-foreground text-xs">{t("The other families can't see positions or names. They can see your trackers' radio numbers and when one was heard.")}</p>
							{:else}
								<p class="text-muted-foreground text-xs">{t("Ask a family in your area that uses Lykta for theirs. No link yet? You can join later.")}</p>
							{/if}
						</div>
						{/if}
						<div class="phone-actions flex flex-wrap justify-end gap-2">
							<Button variant="ghost" onclick={startWithoutGateway}>{groupText.trim() ? t('Join and continue') : t('Start without a gateway')}</Button>
							<Button size="lg" onclick={() => (withoutGateway = false)}>{t('Set up a gateway')}</Button>
						</div>
					{:else}
						<div class="phone-actions flex justify-end gap-2">
							{#if !d.gatewayId}<Button variant="ghost" onclick={() => (withoutGateway = true)}>{t("I don't have a gateway")}</Button>{/if}
							<Button size="lg" disabled={!d.gatewayId} onclick={() => go(3)}>{t('Continue')}</Button>
						</div>
					{/if}
				</Card.Content>
			</Card.Root>

		<!-- STEP 4: save & start -->
		{:else}
			<Card.Root>
				<Card.Header>
					<Card.Title class="text-lg sm:text-xl">{t("You're all set")}</Card.Title>
					<Card.Description>{t("A few last things, then you'll see the map.")}</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4">
					<div class="grid gap-2 rounded-lg border p-3">
						<div class="flex items-center gap-2 font-medium"><Download class="size-4" />{t('Save a backup of your setup')}</div>
						<p class="text-muted-foreground text-sm">
							{t('Your family key exists only on your radios and this device. Keep a copy somewhere private (a password manager is ideal) so you can add phones or radios later.')}
						</p>
						<Button variant="outline" onclick={downloadBackup}><Download />{t('Download backup')}</Button>
					</div>
					{#if catchUpHours() && !(d.noGateway && !d.gatewayId)}
						<div class="grid gap-3 rounded-lg border p-3 text-sm">
							<div class="flex items-center gap-2 font-medium"><History class="size-4" />{t('Positions sent while nobody has Lykta open')}</div>
							<CatchUpChoice on={!!d.catchUp} onChange={(on) => (d.catchUp = on)} />
							<p class="text-muted-foreground text-xs">{t('It applies to the whole family. You can change it at any time in Settings.')}</p>
						</div>
					{/if}
					<div class="grid gap-2 rounded-lg border p-3 text-sm">
						<div class="flex items-center gap-2 font-medium"><Footprints class="size-4" />{t('What happens next')}</div>
						<ul class="text-muted-foreground list-disc space-y-1 pl-5">
							{#if d.noGateway && !d.gatewayId}
								<li>{!groupsWork() ? t('Your trackers appear once you have added a home gateway under Settings.') : d.group ? t('You join the group when the map opens. Your trackers appear when one of its gateways hears them.') : t('Join a group with other families under Settings. Your trackers appear when one of their gateways hears them.')}</li>
							{:else}
							<li>{t('{names} will appear as soon as the gateway hears them, usually within a few minutes. Taking a tracker outside helps the GPS.', { names: d.trackers.length ? andList(d.trackers.map((k) => k.name)) : t('Your trackers') })}</li>
							{/if}
							<li>{@html tb('You\'ll mark places like **Home** and **School** on the map to get "left home" and "arrived" alerts.')}</li>
							{#if d.trackers.some((k) => k.kind === 'bike' || k.kind === 'other')}
								<li>{@html tb("For a bike or other things that stay parked, turn on the **movement alarm** (pencil in the list of radios) to be alerted if it's moved.")}</li>
							{/if}
							<li>{t("Under Settings you can share the setup with a partner's phone.")}</li>
						</ul>
					</div>
					<div class="grid gap-2 rounded-lg border p-3 text-sm">
						<div class="font-medium">{t('View on this device')}</div>
						<div class="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1" role="radiogroup" aria-label={t('View')}>
							{#each [['simple', 'Simple', 'Where everyone is, and when they arrive'], ['detailed', 'Detailed', 'Also battery, signal, radios and history']] as [v, label, hint]}
								<button
									role="radio"
									aria-checked={view === v}
									class="rounded-md px-3 py-2 text-left transition-colors {view === v ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
									onclick={() => (view = v as 'simple' | 'detailed')}
								>
									<span class="block font-medium">{t(label)}</span>
									<span class="block text-xs leading-snug opacity-80">{t(hint)}</span>
								</button>
							{/each}
						</div>
						<p class="text-muted-foreground text-xs">{t('You can change it later in Settings.')}</p>
					</div>
					{#if d.trackers.some((k) => !k.id) || d.gatewayId === 'manual'}
						<Alert.Root>
							<House />
							<Alert.Description>{@html tb('Radios set up in the Meshtastic app will show up in the **list of radios**. Star your trackers there.')}</Alert.Description>
						</Alert.Root>
					{/if}
					<div class="phone-actions flex">
						<Button size="lg" class="w-full" disabled={starting} onclick={start}>
							{#if starting}<RefreshCw class="animate-spin" />{/if}{t('Open the map')}
						</Button>
					</div>
				</Card.Content>
			</Card.Root>
		{/if}
	</div>
</div>
