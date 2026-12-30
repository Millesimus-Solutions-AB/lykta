<script lang="ts">
	/* The start page: set up a family, open one that exists, connect to a radio, or try the demo. */
	import { app, familyInfo, pastedSetup, DEFAULT_BROKER, TOPIC_PREFIX } from '#lib/state.svelte.js';
	import * as M from '#lib/mesh/protocol.js';
	import { t, tb, i18n, LANGS, type Lang } from '#lib/i18n.svelte.js';
	import Languages from '@lucide/svelte/icons/languages';
	import { BleConn, SerialConn } from '#lib/mesh/connections.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import Bluetooth from '@lucide/svelte/icons/bluetooth';
	import Usb from '@lucide/svelte/icons/usb';
	import Wifi from '@lucide/svelte/icons/wifi';
	import RadioTower from '@lucide/svelte/icons/radio-tower';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import Play from '@lucide/svelte/icons/play';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Link2 from '@lucide/svelte/icons/link-2';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import House from '@lucide/svelte/icons/house';
	import QrCode from '@lucide/svelte/icons/qr-code';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import SetupWizard from './setup/SetupWizard.svelte';
	import RestoreGateway from './setup/RestoreGateway.svelte';
	import { loadDraft } from '#lib/setup.svelte.js';

	let mode = $state<'home' | 'remote' | 'direct' | 'setup'>('home');
	const draft = loadDraft();
	const families = $derived(app.families); // left with "Disconnect"
	let channelText = $state('');
	let topic = $state('');
	let broker = $state(DEFAULT_BROKER);
	let username = $state('');
	let password = $state('');
	let showAdvanced = $state(false);
	let httpUrl = $state('http://meshtastic.local');
	let busy = $state(false);
	let error = $state('');

	const parsed = $derived.by(() => {
		if (!channelText.trim()) return null;
		if (/#setup=[\w-]/.test(channelText)) return { channels: [], error: '', setup: true };
		try {
			return { channels: M.parseChannelInput(channelText) as any[], error: '' };
		} catch (e: any) {
			return { channels: [], error: t(e.message || 'Could not read that link') };
		}
	});
	const weakKey = $derived(parsed?.channels.some((c) => !c.key || c.isDefaultKey));
	const isChannelLink = $derived(!!parsed && !parsed.setup && !parsed.error && parsed.channels.length > 0);

	function suggestTopic() {
		const words = ['fjall', 'skog', 'sjo', 'ek', 'lark', 'varg', 'lo', 'falk'];
		topic = TOPIC_PREFIX + words[Math.floor(Math.random() * words.length)] + '-' + Math.random().toString(36).slice(2, 8);
	}

	async function connectRemote(e: Event) {
		e.preventDefault();
		error = '';
		if (parsed?.setup) {
			location.hash = pastedSetup(channelText)!; // also from the whole text of the backup file
			app.ready = false;
			await app.boot();
			return;
		}
		if (!parsed || parsed.error || !parsed.channels.length) return (error = parsed?.error || t('Paste the setup link first'));
		if (!topic.trim()) return (error = t('Enter the root topic your gateway publishes to'));
		busy = true;
		await app.connect({ kind: 'mqtt', broker: broker.trim(), topic: topic.trim(), username, password, channels: parsed.channels });
		busy = false;
	}

	async function direct(kind: 'ble' | 'serial' | 'http') {
		error = '';
		busy = true;
		const ok = await app.connect(kind === 'http' ? { kind, url: httpUrl } : { kind });
		busy = false;
		if (!ok && app.statusDetail) error = t(app.statusDetail);
	}
</script>

{#if mode === 'setup'}
	<SetupWizard onExit={() => (mode = 'home')} />
{:else}
<div class="phone-page bg-background sm:from-muted/40 sm:to-background flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] sm:min-h-full sm:items-center sm:justify-center sm:bg-gradient-to-b sm:p-4 sm:pt-4">
	<Card.Root class="w-full max-w-lg">
		{#if mode === 'home'}
			<Card.Header>
				<div class="flex items-center gap-2 text-xl font-semibold">
					<span class="grid size-8 place-items-center rounded-lg bg-[#e5484d] text-white"><RadioTower class="size-4" /></span>
					Lykta
					<div class="ml-auto flex items-center gap-0.5 text-xs font-normal" role="radiogroup" aria-label={t('Language')}>
						<Languages class="text-muted-foreground mr-1 size-3.5" />
						{#each Object.entries(LANGS) as [code, name]}
							<button
								role="radio"
								aria-checked={i18n.lang === code}
								lang={code}
								class="rounded-md px-2 py-1 {i18n.lang === code ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}"
								onclick={() => i18n.set(code as Lang)}>{name}</button
							>
						{/each}
					</div>
				</div>
				<Card.Description>
					{t("See where your children, pets and bikes are, using small Meshtastic radios. No account, no subscription: your family's radios hold the key, and history stays on your own devices.")}
				</Card.Description>
			</Card.Header>
		{:else}
			<Card.Header>
				<Button variant="ghost" size="sm" class="-ml-2 w-fit" onclick={() => { mode = 'home'; error = ''; }}><ArrowLeft />{t('Back')}</Button>
				<Card.Title class="text-lg">{mode === 'remote' ? t('Join your family') : t('Connect to a radio nearby')}</Card.Title>
				<Card.Description>
					{mode === 'remote'
						? t('Use this when your family is already set up on another phone or computer.')
						: t('Talk straight to a Meshtastic radio: no server and no internet needed, but only while you are near it.')}
				</Card.Description>
			</Card.Header>
		{/if}
		<Card.Content>
			{#if mode === 'home'}
				<div class="grid gap-2">
					{#snippet choice(icon: any, title: string, text: string, onclick: () => void, primary = false)}
						{@const Icon = icon}
						<button
							class="hover:bg-muted/60 flex items-center gap-3 rounded-xl border p-4 text-left transition-colors {primary ? 'border-primary/50 bg-muted/40' : ''}"
							{onclick}
						>
							<span class="grid size-10 shrink-0 place-items-center rounded-lg {primary ? 'bg-primary text-primary-foreground' : 'bg-muted'}"><Icon class="size-5" /></span>
							<span class="grid flex-1 gap-0.5"><span class="font-medium">{title}</span><span class="text-muted-foreground text-sm">{text}</span></span>
							<ChevronRight class="text-muted-foreground size-4" />
						</button>
					{/snippet}
					{#each families as f (f.topic + f.broker)}
						{@render choice(House, t('Back to {name}', { name: f.family?.name ?? f.channels?.[0]?.name ?? f.topic }), familyInfo(f).trackers.join(', ') || t('This family is still on this device.'), () => app.reopen(f), true)}
					{/each}
					{#if draft && draft.step > 0}
						{@render choice(Sparkles, t('Continue setting up'), t('You were at step {n} of 4 for "{name}".', { n: draft.step + 1, name: draft.name }), () => (mode = 'setup'), !families.length)}
					{:else}
						{@render choice(Sparkles, t('Set up my family'), t('Step-by-step: we configure your radios for you. About 10 minutes.'), () => (mode = 'setup'), !families.length)}
					{/if}
					{@render choice(Link2, t('My family is already set up'), t('Use a setup link or QR code, or restore from your home gateway.'), () => (mode = 'remote'))}
					{@render choice(Bluetooth, t('Connect to a radio nearby'), t('Bluetooth, USB or WiFi. Works without internet.'), () => (mode = 'direct'))}
				</div>
			{:else if mode === 'remote'}
				<div class="grid gap-5">
					<div class="bg-muted/50 flex gap-3 rounded-xl p-4 text-sm">
						<span class="bg-background grid size-10 shrink-0 place-items-center rounded-lg"><QrCode class="size-5" /></span>
						<div class="grid gap-1">
							<p class="font-medium">{t('Easiest: scan the QR code')}</p>
							<p class="text-muted-foreground">
								{@html tb("On the device that's already set up, open **Settings → Share setup link**. Scan the code with this phone's camera and Lykta opens ready to go.")}
							</p>
						</div>
					</div>

					<form class="grid gap-4" onsubmit={connectRemote}>
						<div class="grid gap-1.5">
							<Label for="ch">{t('Or paste the setup link')}</Label>
							<Textarea
								id="ch"
								rows={3}
								bind:value={channelText}
								placeholder={t('Setup link from your partner, or a channel link (https://meshtastic.org/e/#…) from the Meshtastic app')}
								class="font-mono text-xs break-all"
							/>
							{#if parsed?.error}
								<p class="text-destructive text-xs">{parsed.error}</p>
							{:else if parsed?.setup}
								<p class="text-success flex items-center gap-1 text-xs"><CircleCheck class="size-3.5" />{t('Setup link: channel, server and places are all included.')}</p>
							{:else if isChannelLink}
								<p class="text-muted-foreground text-xs">
									{t('Meshtastic channel link with {names}. The key stays on this device.', { names: parsed!.channels.map((c) => `"${c.name}"`).join(', ') })}
								</p>
							{/if}
						</div>
						{#if weakKey}
							<Alert.Root variant="destructive">
								<TriangleAlert />
								<Alert.Title>{t('This channel uses the public default key')}</Alert.Title>
								<Alert.Description>{t("Anyone can read it. Create a private channel with a random key for your family's trackers.")}</Alert.Description>
							</Alert.Root>
						{/if}
						{#if isChannelLink}
							<div class="grid gap-4 rounded-xl border p-4">
								<p class="text-muted-foreground text-xs">
									{t("A channel link from the Meshtastic app doesn't say where your gateway sends its packets. Enter that too:")}
								</p>
								<div class="grid gap-1.5">
									<div class="flex items-end justify-between">
										<Label for="topic">{t('Gateway root topic')}</Label>
										<button type="button" class="text-muted-foreground text-xs underline" onclick={suggestTopic}>{t('suggest one')}</button>
									</div>
									<Input id="topic" bind:value={topic} placeholder="{TOPIC_PREFIX}your-family-x7k2" autocapitalize="none" />
									<p class="text-muted-foreground text-xs">{t('Must match MQTT → Root topic on your home gateway.')}</p>
								</div>
								{#if showAdvanced}
									<div class="grid gap-1.5">
										<Label for="broker">{t('Server (WebSocket)')}</Label>
										<Input id="broker" bind:value={broker} />
									</div>
									<div class="grid grid-cols-2 gap-2">
										<div class="grid gap-1.5"><Label for="u">{t('Username')}</Label><Input id="u" bind:value={username} autocomplete="off" /></div>
										<div class="grid gap-1.5"><Label for="p">{t('Password')}</Label><Input id="p" type="password" bind:value={password} autocomplete="off" /></div>
									</div>
								{:else}
									<button type="button" class="text-muted-foreground -mt-2 text-left text-xs underline" onclick={() => (showAdvanced = true)}>
										{t('Server settings ({host})', { host: broker.replace(/^wss?:\/\//, '') })}
									</button>
								{/if}
							</div>
						{/if}
						<div class="phone-actions flex">
							<Button type="submit" size="lg" class="w-full" disabled={busy || !channelText.trim()}>{parsed?.setup ? t('Open the map') : t('Start tracking')}</Button>
						</div>
					</form>
					<RestoreGateway />
					<p class="text-muted-foreground text-xs">
						{@html tb('No one set up yet? Go back and choose **Set up my family**.')}
					</p>
				</div>
			{:else if mode === 'direct'}
				<div class="grid gap-3">
					<Button variant="outline" class="h-auto min-h-9 justify-start py-1.5 text-left whitespace-normal" disabled={busy || !BleConn.supported()} onclick={() => direct('ble')}>
						<Bluetooth />
						<span class="grid min-w-0">
							Bluetooth
							{#if !BleConn.supported()}<span class="text-muted-foreground text-xs font-normal">{t('Chrome/Edge on Android or desktop')}</span>{/if}
						</span>
					</Button>
					<Button variant="outline" class="h-auto min-h-9 justify-start py-1.5 text-left whitespace-normal" disabled={busy || !SerialConn.supported()} onclick={() => direct('serial')}>
						<Usb />
						<span class="grid min-w-0">
							{t('USB cable')}
							{#if !SerialConn.supported()}<span class="text-muted-foreground text-xs font-normal">{t('Chrome/Edge on desktop')}</span>{/if}
						</span>
					</Button>
					<div class="flex gap-2">
						<Input bind:value={httpUrl} class="flex-1" aria-label={t('Radio address')} />
						<Button class="h-auto self-stretch" variant="outline" disabled={busy} onclick={() => direct('http')}><Wifi />WiFi</Button>
					</div>
				</div>
			{/if}

			{#if error}<p class="text-destructive mt-3 text-sm">{error}</p>{/if}

			{#if mode === 'home'}
				<Separator class="my-5" />
				<div class="flex items-center justify-between gap-3 pb-[env(safe-area-inset-bottom)] sm:pb-0">
					<p class="text-muted-foreground flex items-center gap-1.5 text-xs">
						<ShieldCheck class="size-3.5 shrink-0" />{t('The server only relays encrypted packets.')}
					</p>
					<Button variant="secondary" size="sm" disabled={busy} onclick={() => app.connect({ kind: 'demo' })}><Play />{t('Try the demo')}</Button>
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
{/if}
