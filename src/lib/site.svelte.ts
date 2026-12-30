/* Where this Lykta lives. Normally on its own address. In Home Assistant's sidebar it is served from a private path that
 * only works for people logged in there (/api/hassio_ingress/<token>/), so links to other devices need more care. */
const here = typeof location === 'undefined' ? null : location;
const HA_PATH = '/api/hassio_ingress/';
export const inHomeAssistant = !!here?.pathname.startsWith(HA_PATH);

/** Broker for browsers: the env setting, or the server this app is served from (wss://<site>/mqtt). */
export const DEFAULT_BROKER =
	(import.meta.env.PUBLIC_MQTT_BROKER as string) ||
	(here ? `${here.protocol === 'https:' ? 'wss' : 'ws'}://${here.host}${here.pathname.replace(/[^/]*$/, '')}mqtt` : '');

let publicSite = $state<string | null>(null);
let groups = $state(!inHomeAssistant);
let catchUp = $state(0);
/** From /api/info. site: the server's own public address (https://…), if it has one besides Home Assistant. */
export function setServer(info: { site?: string | null; groups?: boolean; catchUp?: { hours: number } | null } | null) {
	catchUp = info?.catchUp?.hours ?? 0;
	publicSite = info?.site?.replace(/\/+$/, '') || null;
	if (info?.groups === false) groups = false;
}
/** How many hours this server can keep a family's packets in its memory, if they want (mesh/catchup.js). 0: not offered. */
export const catchUpHours = () => catchUp;
/** Groups need the families' gateways on the same server. In the Home Assistant app each family has its own. */
export const groupsWork = () => groups;

/** No link can open Lykta directly on another device: it has to be pasted into Lykta inside Home Assistant there. */
export const mustPaste = () => inHomeAssistant && !publicSite;
/** What links to this Lykta start with. */
export const linkBase = () => (inHomeAssistant && publicSite ? `${publicSite}/` : `${here!.origin}${here!.pathname}`);

/** The broker on the server a page address belongs to. */
export const brokerAt = (page: string) => `${page.replace(/^http/, 'ws').replace(/[^/]*$/, '')}mqtt`;

/** Addresses inside Home Assistant differ between devices and installations, so they always mean "this server". */
export const knownBroker = (broker: string) => (broker?.includes(HA_PATH) ? DEFAULT_BROKER : broker);
/** The address to put in a link for another device. */
export const brokerForLink = (broker: string) =>
	broker.includes(HA_PATH) && publicSite ? `${publicSite.replace(/^http/, 'ws')}/mqtt` : broker;
/** The address to connect to from here: Home Assistant's page may only connect to its own server. */
export const reachableBroker = (broker: string) => (inHomeAssistant ? DEFAULT_BROKER : knownBroker(broker));
