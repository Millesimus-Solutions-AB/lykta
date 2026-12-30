<div align="center">

# 🏮 Lykta

**A friendly live map for the people, pets and things you care about, using Meshtastic trackers.**

No accounts · no subscription · no server that can see where you are

[Features](#features) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Hosting](#hosting) ·
[Setting up a family](#setting-up-a-family) · [Security](WHITEPAPER.md)

</div>

---

Lykta (Swedish for *lantern*) is a web app that shows where your [Meshtastic](https://meshtastic.org) trackers are,
on a map built for families rather than radio enthusiasts. Put a tracker on a child on the way to school, on the
dog's collar, or hidden on a bike, and Lykta answers everyday questions: *Have they left school? Where did the dog
run off to? Is the bike still where I left it?* It also sets up the radios for you, so you don't need the
Meshtastic app.

Positions are encrypted on the tracker and decrypted only on the family's own phones and computers. The server
only relays ciphertext (and, if a family chooses, holds on to it in memory for up to 48 hours), and every family on it is walled off from the others. Several families can share one
server, and their radios relay for each other, so coverage improves as more families join.

> **Status:** early prototype for testing. Radio protocol, encryption, family isolation and sync are tested against
> a local deployment, and a Heltec V3 has been set up as a home gateway from the app. Trackers over the air in a group,
> and notifications on real phones, have not been verified yet.

### Simple view

Where everyone is and when they arrive. This is what the family sees by default.

<p align="center">
  <img src="docs/images/simple-desktop.webp" width="100%" alt="Simple view: Edith on the way to school, Teo cycling to football practice, Sigge the dog out on a walk">
</p>
<p align="center">
  <img src="docs/images/simple-phone.webp" width="24%" alt="Everyone on the map, on a phone">
  <img src="docs/images/simple-phone-follow.webp" width="24%" alt="Following Edith, who arrives at school around 08:00">
  <img src="docs/images/simple-phone-route.webp" width="24%" alt="Edith's route today">
  <img src="docs/images/welcome.webp" width="24%" alt="The welcome screen: set up a family, join one, or connect to a radio nearby">
</p>

### Detailed view

Adds battery, signal, usual trips, radios and history. Each device chooses its own view in Settings.

<p align="center">
  <img src="docs/images/detailed-desktop.webp" width="100%" alt="Detailed view: speed, usual trip, battery, signal and satellites for each tracker, with today's trails on the map">
</p>
<p align="center">
  <img src="docs/images/detailed-phone.webp" width="24%" alt="Detailed cards on a phone">
  <img src="docs/images/detailed-phone-history.webp" width="24%" alt="History: choose who and when">
  <img src="docs/images/detailed-phone-nodes.webp" width="24%" alt="All radios in range">
</p>

The pictures show the demo family. Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

## Features

**On the map**
- 🗺️ Live map with a card per tracker: *"At School since 08:02"*, *"Cycling, 14 km/h, heading north"*,
  *"Sigge is running"* or *"Cargo bike: parked"*
- 🧒🐕🚲 Trackers can be a **person, pet, bike or something else**. Icons and wording follow what it's on
- 🎒 Trips: progress from Home to School, distance left, **ETA**, and when they left
- 🧠 **Learns usual trips** on the device: *"Home → School, usual trip, usually 11 min"*, so the destination and ETA are
  known from the moment they leave
- 📍 Places (home, school, practice) with alerts when they arrive and leave, plus travel time
- 🚨 **Movement alarm** for things that should stay put: alerts if a parked bike (or car, or bag) moves more than ~60 m
- ⚠️ Warnings when a tracker goes silent outside a known place, or its battery runs low
- 🔋 **Battery forecast** from each tracker's battery trend (*"lasts until about tomorrow 15:00"*), and an evening
  reminder to charge it if it won't last until the next evening (detailed view)
- 📡 **Home gateway offline?** When every radio goes quiet at once, Lykta says the gateway is probably off or without
  internet, instead of warning about each tracker
- 🔍 **Search mode** for a lost pet or missing bike: the map follows it and Lykta asks for its position every
  3 minutes. *Faster updates* switches the tracker to a search profile (GPS always on) through your own radio, and
  *Found it* offers to switch it back
- 🕘 History playback per day, with distance, moving time and top speed
- 🔔 Notifications, and an installable app on phones (PWA)
- 👵 **Simple or detailed view**, chosen per device: a calm view for grandparents and older kids, the full one for whoever runs the radios
- 🌍 **English and Swedish**, chosen per device. Dates and times use the Swedish style (24-hour clock, 5 Dec)
- 👨‍👩‍👧 Share access with a partner via QR code; all of a family's devices stay in sync

**Radio setup (no Meshtastic app needed)**
- 🧙 A guided setup over Bluetooth or USB for trackers and the home gateway
- 🔑 Creates a random 256-bit family key on your device, with full-precision positions
- 🔋 Battery-saver, long-life and responsive position profiles, or your own time between positions (5 minutes to a day)
- 📬 Optional **catch-up**: positions sent while nobody had Lykta open are held, still encrypted, in the server's memory
- 🧩 Changes only what it needs to on the radio, in a single transaction
- 💡 Turns a radio's blinking status light off, for a bedroom or a hidden tracker
- 📦 Tracks each radio's firmware version, and updates it to the newest Meshtastic over USB

**Operations**
- 🐳 One Docker Compose stack: Caddy (automatic HTTPS), Mosquitto, and a tiny registration service
- 🔄 Running apps update themselves when a new version is deployed, without interrupting setup
- 🎭 Demo mode with real end-to-end encryption: click **Try the demo**

## How it works

```
 Tracker ──────────LoRa──▶ other families' nodes ──LoRa──▶ family's home gateway (WiFi)
 (encrypts with the        (relay, can't read)                   │ MQTT, still encrypted
  family key)                                                     ▼
                                   Lykta server: relays ciphertext, stores nothing
                                   Caddy (HTTPS) · Mosquitto (per-family ACLs) · registrar
                                                                  │ wss://
                                                                  ▼
                     Parent's browser: decrypts with the family key, map, alerts, local history,
                     end-to-end encrypted sync with the family's other devices
```

1. The **tracker** broadcasts its GPS position over LoRa, encrypted with the family's channel key (AES-256).
2. Any Meshtastic node in range relays it. Only the family's **home gateway** can decrypt it. The gateway forwards the
   still-encrypted packet to the family's private MQTT topic.
3. The **browser** subscribes to that topic over secure WebSockets, decrypts with WebCrypto and updates the map.
4. History is stored in the browser (IndexedDB). The family's devices sync it among themselves, encrypted end to end.

You can also connect **directly to a radio** over Bluetooth, USB or WiFi, with no server at all. That only works
near the radio, and Bluetooth/USB need Chrome or Edge.

For the threat model, the cryptography and what the server can still see, read the
**[security whitepaper](WHITEPAPER.md)**.

## Quick start

Requires Node 20+ (tested with Node 22).

```bash
npm install
```

```bash
npm run dev
```

Open the printed URL and click **Try the demo** to see two children, a dog and a parked cargo bike in Majorna, Gothenburg.

Build the static site (output goes to `build/`):

```bash
npm run build
```

When the app is served by a Lykta server, no configuration is needed: it finds the broker at its own address.
[`.env.example`](.env.example) lists optional overrides, such as `PUBLIC_MQTT_BROKER` for an external broker.

## Hosting

[`deploy/`](deploy/README.md) contains a production stack for a small VPS:

| Service | Purpose |
|---|---|
| **Caddy** | Serves the app, gets HTTPS certificates automatically, proxies `/mqtt` and `/api` |
| **Mosquitto** | MQTT broker. One account per family, limited to its own topic. Stores nothing on disk except account hashes |
| **Registrar** | Creates a family's broker account on request. Takes no personal data |

It also includes scripts to prepare a fresh Ubuntu/Debian server (firewall, fail2ban, unattended upgrades), deploy
updates, manage families and make backups. See [deploy/README.md](deploy/README.md) for step-by-step instructions.
It includes a load test (`deploy/scripts/bench.sh`); with one CPU the broker carried 2,400 simulated families without
strain. For more, extra brokers on other machines can share the families ([several brokers](deploy/README.md#larger-installations-several-brokers)).
`broker/` is a minimal, broker-only example.

### At home

- **Home Assistant:** everything in one app, with Lykta in the sidebar ([guide](homeassistant/lykta/DOCS.md)). Add this
  repository's address under **Settings → Apps → App store → ⋮ → Repositories**.
- **Raspberry Pi or another computer**, behind a proxy you already have: [At home](deploy/README.md#at-home).

## Setting up a family

Click **Set up my family** on the welcome screen. The guide takes about 10 minutes:

1. **Family channel:** pick a name and region. A random 256-bit key is created on your device, and the server
   creates the family's broker account and private topic (`msh/fam/<random>`).
2. **Trackers:** choose what it will track (person, pet, bike or something else), name it, and connect it over
   Bluetooth or USB. The guide writes a neutral name (such as `Lykta 3f2a`), family channel, LoRa settings,
   the `TRACKER` role and a position profile:
   - *Battery saver* (default): broadcasts after 50 m of movement, at most once a minute, and every 10 minutes when
     still. The GPS rests up to 2 minutes between fixes.
   - *Long life*: the GPS sleeps 5 minutes between fixes, so positions come about every 5 minutes while moving
     (after 100 m), and every 10 minutes when still. The radio keeps listening, so it still relays and is reachable.
     Aims for several days per charge; good for a pet, a bike or an older child.
   - *Responsive*: `CLIENT` role and more frequent updates. Better tracking, shorter battery life.
   - *Choose the time yourself*: 5 minutes to 24 hours between positions, for example every 4–6 hours for a parked
     bike. See [Time between positions](#time-between-positions).

   Every tracker also sends a **sign of life** with its battery level every 30 minutes. Meshtastic has had this switched
   off by default since 2.7, so trackers set up with an earlier version of Lykta need their profile set once more.
3. **Home gateway:** connect it and enter the home WiFi. The guide sets up WiFi, the MQTT uplink with **encryption
   on** (and downlink, so the family can ask trackers where they are from anywhere), and the family's broker login. The WiFi password goes straight to the radio and is never stored.
   Most gateways have no GPS, so the guide also asks where it stands (Home, or where you are now) and gives it a
   **fixed position** with GPS off. The gateway itself isn't drawn on the map (it never moves), but if the family has
   no *Home* place yet, its position becomes the first Home, and the map opens there until a tracker is heard. Pick
   *It has its own GPS* to leave it alone; Home is then placed from the gateway's first GPS fix instead.
4. **Backup:** download the setup file (it contains the setup link), then open the map. A *Getting started* checklist
   waits for the radios and helps you mark Home and another place (school, work…). For a bike, turn on the movement
   alarm with the pencil in **Nodes**.

### Getting back in

There are no accounts, so the server can't reset anything. If every phone and computer is lost or signed out, choose
**My family is already set up** and either:

- **Paste the setup link**, or the whole text of the backup file. Lykta shows *Save your way back in* on the device
  that set up the family until the link has been copied, downloaded or shared. Keep it in a password manager.
- **Restore from my gateway:** plug the home gateway into a computer with USB (Chrome or Edge). It holds the family key
  and the server login, and Lykta only reads them. Places, history and group membership aren't on the gateway: they
  come back from another family device, or have to be set again.

One device can keep several families: open or paste another family's setup link, and switch under **Settings → Families on
this device**. Lykta follows one at a time, so only the open family gives alerts.

A family without a gateway only has the link. The gateway doesn't ask for a password over USB or on your own network,
so keep it at home, and keep guests on a separate WiFi.

### Changing a tracker's profile later

Open the tracker's pencil in **Nodes** → **Battery and updates**, pick a profile, then either:

- **Through my radio:** Lykta connects to your own handheld radio (Bluetooth or USB, or the radio Lykta is already
  connected to) and sends the change over the mesh as Meshtastic *remote administration*. The commands are
  public-key encrypted direct messages, and the tracker accepts them only from radios listed as its admins, with a
  passkey it issued in the last 5 minutes. The tracker must be within reach of your radio, directly or via relays.
  Each step is a LoRa round trip, so a switch takes from a few seconds to a few minutes.
- **With the tracker in hand:** connect to the tracker itself, as during setup.

For the first option the tracker has to trust your radio. Add your radio under **Settings → Set up another radio →
Handheld radio (for a parent)**. Lykta then writes its public key into every tracker set up afterwards from that device
(at most 3 radios per tracker). The list of trusted radios stays on the device where you added them (see **Settings →
Radios**) and is never taken from synced data or radio packets, since anyone with the family channel key could forge
those. Trackers set up earlier need one setup round "in hand" first. Remote administration needs
firmware 2.5 or later on both radios. It doesn't go through the home gateway yet: that would need MQTT downlink on
the gateway and is untested with Meshtastic firmware (see the remote-admin notes in `src/lib/mesh/radio.js`).

Every radio step has a **Use the Meshtastic app instead** fallback, which shows a QR code and the values to enter by
hand. More radios can be added later from **Settings → Set up another radio**. A partner joins with
**Settings → Share setup link** (QR code).

### Time between positions

With *Choose the time yourself*, the GPS is off between positions: it wakes once per interval, finds the position, and
is switched off again. That saves the most, because one GPS fix uses more than ten times the power of a radio message.

- **Alerts come late.** The movement alarm and "left"/"arrived" can only react when there is a new position.
- **The radio stays on.** It uses a few milliamps, and that sets the limit for how long the battery lasts however rarely
  the GPS wakes. In return the tracker still relays, and can be switched to the search profile by a radio nearby.
- **No view of the sky** (a cellar, a bike room): the firmware tries again at least once an hour, for up to 5 minutes, so
  a tracker kept indoors saves less.
- The card shows when the GPS found the position if that was well before it was sent, and warns when three signs of life
  in a row are missing.

Not yet measured on a real tracker.

### Asking a tracker where it is

The ↻ button on a tracker's card asks it for its position now, whatever its profile: the radio keeps listening even
while the GPS sleeps. The card says when it answered, or that it didn't.

- **From anywhere:** the request goes through the server to the home gateway, which sends it out over the radio. This
  needs **downlink** on the gateway's family channel, which the setup guide turns on. Gateways set up before this have
  it off: run the gateway setup again (or turn on *Channels → family channel → Downlink enabled* in the Meshtastic app).
- **Connected to a radio:** the request goes straight out from that radio.
- The answer is the tracker's latest GPS fix. With *Battery saver* or *Long life* the GPS only wakes every 2 or 5
  minutes (with your own time: once per interval), so the position can be that old even though it just arrived.
- Recent Meshtastic firmware answers the same asker at most once every 3 minutes, so the button rests that long.

Not yet tested with real radios: that the gateway accepts the request from the broker and puts it on the air.

### Things to know about radios

- Bluetooth and USB need Chrome or Edge on desktop or Android. **iPhone Safari has no Web Bluetooth**: use the
  Bluefy browser or the Meshtastic-app fallback. The default Bluetooth PIN on most radios is `123456`.
- **Family Bluetooth PIN:** setup switches every radio to a fixed PIN derived from the family channel key, so strangers
  nearby can't pair with a child's tracker using `123456` and read the channel key or change it. Every device with the
  family's setup link computes the same PIN (shown under **Settings → Radios**); nothing extra is stored or synced.
  Radios set up before this keep their old PIN until set up again.
- **Names stay in Lykta:** Bluetooth shows a radio's short name to every phone nearby, so trackers and parents' radios get
  a neutral one. The real name is synced encrypted between the family's devices. Trackers set up before this: the pencil
  under **Radios → Hide the name on the radio**. A family restored from its gateway alone has to name its trackers again.
- **New IDs:** firmware 2.8 gives a radio a new ID. When Lykta does the update, the tracker's name, settings and history move
  along, on all of the family's devices. Updated some other way? Use the pencil on the old one under **Radios → Move the
  history to…**.
- On ESP32 boards, turning on WiFi turns off Bluetooth. Use a dedicated board for the gateway.
- A radio counts as stale after 15 minutes without a position.
- **Firmware:** versions are recorded whenever a device talks to a radio directly. The Nodes tab flags radios older
  than the latest stable release. Update them with the official Meshtastic Web Flasher.
- **Battery:** the GPS and the always-listening radio use most of it. Rough estimates for card-sized trackers
  (T1000-E 700 mAh / MeshTracker X1 1,100 mAh), not measurements:

  | Profile | T1000-E | MeshTracker X1 |
  |---|---|---|
  | Responsive | ~1 day | ~1.5 days |
  | Battery saver | ~1–2 days | ~2–3 days |
  | Long life | ~3 days | ~4–5 days |

  Expect less in winter cold, and when the GPS struggles indoors or between tall buildings.

### Setting up by hand with the Meshtastic app

- A channel with a random key and **Position precision: full**, on every family radio.
- Gateway MQTT: root topic `msh/fam/<slug>`, **Encryption enabled = ON** (it defaults to off on custom brokers, and
  then positions reach the broker in plain text), JSON off, and uplink and downlink on for the family channel.
- Then, in Lykta, choose **My family is already set up** and paste the channel link and root topic.

## Sharing coverage between families

Every Meshtastic node relays packets it can't decrypt. The more families join, the better everyone's coverage, and
no family can read another's positions. For radios to hear each other they must share:

- the same region and modem preset (for example EU_868, MediumFast), and
- **the same frequency slot, set explicitly**. By default the slot is derived from the channel name, so families with
  different private channels would end up on different frequencies. Lykta sets one slot for the whole deployment.

Leave rebroadcast mode at `ALL`. A few well-placed rooftop nodes (`ROUTER` role) near schools help a lot.

### Groups: borrowing each other's gateways

Relaying over the radio only helps if the packet finally reaches the child's own gateway. In a group, any member's
gateway can pass it on over the internet instead (Settings → Group with other families, detailed view). One family
creates the group and sends the others its link.

Standard Meshtastic firmware only uploads packets it has the key for, so the gateway needs **Lykta's gateway
firmware**: Meshtastic with one addition (see below). Without it, the app shows an **Upgrade my gateway** button in
place of the group. Plug the gateway into a computer with USB, press the button and pick the radio (Chrome or Edge).
It takes about 3 minutes and keeps the radio's settings. **Update Meshtastic** in the app switches it back.

A family can also start **without a gateway** and rely on a group. It then only sees its trackers where another
family's gateway hears them, and the app recommends getting one. The setup guide takes the group link right there, so
the family has coverage from the start. As soon as it has a gateway of its own, the rule above applies.

Packets stay encrypted with the child's family key: the other families and the server can't read them. Members can
see each other's radio numbers and when one is heard. Only positions and battery reports up to 10 minutes old are
accepted. "Ask for position now" doesn't go through a group. The gateway needs its own WiFi or Ethernet
connection, and the group has to be on the same Lykta server as the family.

### The gateway firmware

It lives in its own repository, [lykta-firmware](https://github.com/Millesimus-Solutions-AB/lykta-firmware): a small
patch to Meshtastic, the list of boards, and a GitHub workflow that builds and publishes it. The server fetches the
newest release at start and every six hours, checks it, and offers it to the app. Visitors' browsers never contact
GitHub. Without the firmware, everything but the upgrade button works.

The app only installs firmware signed with Lykta's key. To try a local build, sign it (`sign.sh` there) and start the
registrar with `FIRMWARE_DIR` set to its `dist` folder.

## Sync between devices

All of a family's phones and computers keep the same places, radios, names, colours, tracker types, movement alarms and the last 14 days of history.
You can turn sync off per device in Settings.

- Messages are encrypted with a key derived from the family key (HKDF → AES-256-GCM) and sent through the family's
  topic. The server only relays them. It holds just the latest encrypted settings message, in memory.
- Places and settings merge per item: the latest change wins. Deletions are remembered for 90 days, so a place
  you deleted doesn't come back from a device that was offline.
- **How devices notice they are out of sync:** when a device connects, and every 30 minutes, it announces how many
  positions and events it has for each hour (counts only, encrypted). Any device with more for some hour sends what
  it has. When the counts match, nothing more is sent.
- History is exchanged only while two devices are online at the same time.

## Catch-up

The server normally passes positions on and keeps nothing, so what a tracker sends while nobody in the family has Lykta
open is lost. A family can choose, in the setup guide or in Settings, to have the server hold on to it. **It is off unless
the family turns it on.**

- Only the encrypted packets are held. The key never reaches the server, so whoever runs it can't see positions or names.
- They are held in memory only and never written to disk. They are deleted after 48 hours, and at once if the family turns
  it off or the server restarts.
- What it does reveal to someone who gets into the running server: which radio numbers sent something during those hours,
  and when. Not where they were.
- The next device to open Lykta fetches them, decrypts them and adds them to the history. "Left School" and "arrived at
  Home" get the times they happened, and are listed without alerts.
- The server locks that memory, so the operating system can't move it to disk either. See
  [deploy/README.md](deploy/README.md#catch-up-memory-only).
- After a restart of the server, it starts again when one of the family's devices opens Lykta.

## Destination and ETA

Lykta doesn't know where a tracker is going; it guesses, and only between places you've marked:

1. **Usual trips.** Every finished trip (left place A, arrived at place B) is learned from the history on the device.
   When a tracker leaves a place, Lykta looks at earlier trips from there at a similar time of day (±90 min, weekday
   or weekend, recent trips count more). If they clearly point at one place, that's the destination.
2. **Direction of travel.** Otherwise, or if it's clearly heading somewhere else, the destination is the marked place
   it's getting closer to fastest over the last 5 minutes.
3. **ETA.** With a usual route: progress along that route and the usual duration, adjusted to today's pace. Without
   one: straight-line distance ÷ average speed.

Trips are worked out on each device from its own history and never sent anywhere. They're kept for a year (positions
for 60 days), deleted with *Forget and delete history*, and learning can be turned off in Settings.

## Coverage map (debug)

Settings → Debug (detailed view) has a switch for a measured coverage map: 50 m squares over the last 30 days of
the family's trackers. Squares where positions arrived are coloured by how many arrived and by the signal margin
the receiving radio measured (SNR above Long Fast's decoding limit of −17.5 dB). Squares where positions went
missing are estimated from gaps: a moving tracker sends every 30–60 s (its usual rhythm is measured from its own
history), so a longer silence marks the stretch
between the positions on either side. Squares with few observations are paler, since one or two passes can be
chance (signals vary by about ±8 dB). Useful for finding where a roof antenna or a relay node would help. For a
model of coverage before you have trackers out, see the [3D coverage simulation](docs/coverage/).

Another switch there adds buttons to the History tab for removing a wrong position, or an event it caused, such as a false
"left home". The family's other devices follow. The row stays in each device's database, marked as removed, until it is
60 days old like the rest: if it were erased, the next device would send it back. Undo is offered for ten seconds.

## Simple and detailed view

Each phone or computer picks its own view in **Settings → View on this device**.

| | Simple | Detailed |
|---|---|---|
| Cards | Name, how fresh, and one line: *"At School since 08:02"*, *"On the way to School"* with a progress bar and *"Arrives around 08:14"* | Also speed, heading, distance, battery, signal, satellites and *"learned from N trips"* |
| Warnings | Silent tracker, battery below 20 % (with the percentage), movement alarm, home gateway offline | All of them, including poor GPS precision, battery forecast and charge reminders |
| Map | Only the trackers you follow. Lines for the last 24 hours when you switch on *Trails, 24 h* | Every radio, with trails for the last hour or 24 hours |
| Tabs | Activity, Places, Settings | Also Nodes and History |
| Activity | Arrivals, departures, messages and warnings | Also radios coming online |
| Settings | View, notifications, sharing the setup link, install. *More settings* opens the rest in place | Everything at once: also connection, radios, sync, trip learning, disconnecting and debug |

Every device starts in the simple view. Whoever sets up the family picks Simple or Detailed at the end of the setup
guide. The choice is stored only on that device (`localStorage`) and can be changed in Settings.

## Languages

Lykta is in English and Swedish. It follows the browser's language the first time (Norwegian and Danish get Swedish),
and can be changed in **Settings → Language** or on the welcome screen. The choice is stored only on that device.

Activity entries are saved as a template plus values, so each device shows them in its own language. Entries saved by
versions before this change stay in English. Place and tracker names are the family's own and are never translated.

**Adding a language:** the code's English text is the lookup key. Copy `src/lib/i18n/sv.ts` to a new file, translate the
values, and list it in `LANGS` and `DICTS` in `src/lib/i18n.svelte.ts`. Then check that nothing is missing:

```bash
node scripts/i18n-check.mjs sv
```

## On phones

Lykta is built for phones first: full-screen setup steps, a draggable bottom sheet over the map, and large touch
targets. Add it to the home screen to get an app icon and notifications. **On iPhone, notifications only work after
installing it to the home screen.**

## Limits

- Alerts and history recording only happen **while Lykta is open** on some device of the family (with
  [catch-up](#catch-up), the history is filled in afterwards). That includes the
  movement alarm. It also only reacts when the tracker sends a position, so a thief who switches the tracker off or
  takes it out of radio range shows up as "silent", not as moving.
- Positions arrive only while the tracker is within radio range of a gateway, directly or via relays. Out of range,
  the map shows the last known position and its age.
- Lykta can't send text messages. Messages a tracker sends do show up under Activity.
- There is no in-app key rotation yet. If a setup link leaks, set up the radios again with a new key, and reset the
  broker password with `deploy/scripts/family.sh reset`.

## Security

Short version: the family key is created on your device and never reaches the server. The server relays only
ciphertext, stores no user data and no connection logs, and isolates each family with broker ACLs. The full threat
model, cryptography, what metadata remains visible, and known limitations are in **[WHITEPAPER.md](WHITEPAPER.md)**.

## Tech stack

[SvelteKit](https://svelte.dev) (Svelte 5, static adapter) · [shadcn-svelte](https://shadcn-svelte.com) +
Tailwind CSS · [Leaflet](https://leafletjs.com) with OpenStreetMap · [MQTT.js](https://github.com/mqttjs/MQTT.js) ·
WebCrypto, Web Bluetooth and Web Serial · Caddy, Mosquitto and Node.js on the server.

The Meshtastic protobuf encoding and decoding, channel encryption and radio framing are implemented directly in
`src/lib/mesh/protocol.js`, without the official SDK, to keep the bundle small.

## Project structure

Where to start reading: `src/routes/+page.svelte` is the page, and `src/lib/state.svelte.ts` is what it shows. A position comes
in through `connections.js`, is unpacked by `protocol.js` and placed on the map by `tracker.js`. Each file begins with a
comment about what it does. Functions that several files need are in `mesh/util.js`, `mesh/geo.js`, `browser.ts` and
`format.ts`.

| Path | What |
|---|---|
| `src/lib/mesh/protocol.js` | Protobuf encoding/decoding, channel links, AES-CTR (WebCrypto), radio framing |
| `src/lib/mesh/connections.js` | MQTT, Bluetooth, USB, WiFi and demo connections |
| `src/lib/mesh/radio.js` | Radio configuration: admin messages and setup plans for trackers and gateways |
| `src/lib/mesh/tracker.js` | Places, trips, ETA, alerts, IndexedDB storage |
| `src/lib/mesh/geo.js` | Distance and direction between two positions |
| `src/lib/mesh/util.js` | Shared helpers: waiting, reading stored values, sealing messages |
| `src/lib/mesh/trail.js` | The lines on the map, without GPS drift |
| `src/lib/mesh/trips.js` | Learned usual trips: destination and ETA guesses from history |
| `src/lib/i18n.svelte.ts`, `src/lib/i18n/` | Languages: `t()` lookups and the Swedish texts |
| `src/lib/mesh/sync.js` | End-to-end encrypted sync between a family's devices |
| `src/lib/mesh/catchup.js` | Fetches positions sent while nobody had Lykta open (server side: `deploy/registrar/catchup.mjs`) |
| `src/lib/mesh/group.js` | Groups of families: sealed packets and tracker lists on a shared topic |
| `src/lib/mesh/trip.js`, `src/lib/trips.svelte.ts` | School trips: sharing a tracker with the teachers |
| `src/lib/setup-link.ts` | Packs and reads setup links |
| `src/lib/browser.ts` | Copying, saving files, QR codes, asking the server |
| `src/lib/format.ts` | Times, distances and names as text |
| `src/lib/flash.ts` | Installs the gateway firmware over USB |
| `src/lib/meshtastic.ts` | Updates radios to standard Meshtastic, with the rules of [Meshtastic's web flasher](https://github.com/meshtastic/web-flasher) (GPL-3.0) |
| `deploy/registrar/meshtastic.mjs` | Passes on Meshtastic's list of versions and its files, so browsers only contact Lykta |
| `deploy/registrar/gateway-firmware.mjs` | Fetches the gateway firmware the app offers |
| `src/lib/state.svelte.ts` | App state (Svelte 5 runes) |
| `src/lib/setup.svelte.ts` | Setup guide draft, defaults, registration and backup |
| `src/lib/updates.svelte.ts` | Safe automatic reloads on new deploys |
| `src/lib/firmware.svelte.ts` | Radio firmware versions and update hints |
| `src/lib/install.svelte.ts` | Install-to-home-screen support |
| `src/lib/components/` | Map, person cards, panels |
| `src/lib/components/ui/` | Buttons, dialogs and other basics from shadcn-svelte |
| `src/lib/components/setup/` | Setup guide, radio setup, manual fallback |
| `src/service-worker.ts` | Notifications (no offline caching) |
| `deploy/` | Production stack: Caddy, Mosquitto, registrar, server scripts |
| `homeassistant/` | Everything in one Home Assistant app |
| `broker/` | Minimal broker-only example |

## Development

```bash
npm run check
```

```bash
npm run build && npm run preview
```

```bash
node scripts/i18n-check.mjs sv
```

To run the full server stack locally, see [deploy/README.md](deploy/README.md) (Docker Compose).

## Acknowledgements

Built on the work of the [Meshtastic](https://meshtastic.org) project. Lykta is an independent project and is not
affiliated with or endorsed by Meshtastic.

## License

Copyright © 2026 Millesimus Solutions AB

Lykta is free software under the [GNU Affero General Public License v3.0](LICENSE) only. You may use, change and share
it. If you change it and let others use it over a network, you must offer them your source code. It comes with no
warranty.

The gateway firmware is in its [own repository](https://github.com/Millesimus-Solutions-AB/lykta-firmware) and is
GPL-3.0, like Meshtastic. The map data in `docs/coverage/` is © OpenStreetMap contributors, under the
[ODbL](https://www.openstreetmap.org/copyright).
