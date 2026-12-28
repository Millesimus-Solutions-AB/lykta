# Lykta: how it works and why it is private

*A short technical whitepaper. Version 0.1, December 2026.*

## Summary

Lykta shows where a family's Meshtastic trackers are (on a child, a pet, a bike), on a map in the family's browser.
It is built so that **no server ever holds the information it protects**: positions are encrypted on the tracker and
only decrypted on the family's own devices. The server is a relay. It has no user accounts, no database of positions, and no way to decrypt
what passes through it.

This paper describes the system, the threat model, which cryptography protects what, what the server can still see
(metadata), and the known limits.

---

## 1. System overview

```
 Tracker (person, pet, bike)     Other families' nodes            Family's home gateway
 (GPS + LoRa radio)  ──LoRa──▶   relay, cannot decrypt   ──LoRa──▶ (Meshtastic radio on WiFi)
   AES-256 encrypts                                                  │ MQTT, still encrypted
                                                                     ▼
                        Lykta server: Caddy (HTTPS) + Mosquitto (MQTT broker) + registrar
                        relays ciphertext between the gateway and the family's devices
                                                                     │ wss:// (TLS)
                                                                     ▼
                 Parent's browser: decrypts with the channel key, shows the map, raises alerts,
                 stores history locally (IndexedDB), syncs with the family's other devices (end-to-end encrypted)
```

| Part | Role | Holds secrets? |
|---|---|---|
| Tracker radio | Sends its GPS position every 1–10 min, encrypted with the family channel key | Channel key |
| Other nodes | Relay packets they can't read (standard Meshtastic flooding) | No |
| Home gateway | Forwards the family's encrypted packets to the broker (MQTT uplink) | Channel key, broker login |
| Lykta server | Serves the static app; relays MQTT messages between a family's gateway and devices | Broker password **hashes** only |
| Parent's browser | Decrypts, displays, stores history, sends alerts | Channel key, broker login, history |

The app can also talk to a radio directly over Bluetooth, USB or WiFi, with no server involved at all.

## 2. Threat model

**What we protect:** the location of whatever a tracker is on (most sensitively, a child), now and in the past, and the family's places (home, school, activities).

**Adversaries we design against:**

1. **Someone in radio range**, including other families using the same mesh, who receives every LoRa packet.
2. **The internet**, scanning and attacking the server.
3. **The server and its operator**, including anyone who later compromises or seizes the server.
4. **Other families on the same server**, who hold valid broker accounts.

**Out of scope or only partly covered** (see section 8): a compromised parent's phone; someone who obtains the
family's setup link or backup file; a malicious operator who changes the app's JavaScript; traffic analysis by a
radio observer.

**Trust anchor:** the **family channel key**, a 256-bit random key created on the parent's device during setup.
Whoever has it can read the family's positions. It never leaves the family's radios and devices.

## 3. Cryptography

### 3.1 On the radio link (Meshtastic channel encryption)

- During setup the browser creates a 256-bit key with `crypto.getRandomValues` and writes it to every family radio
  as the primary channel's PSK. It is never sent to the server.
- Meshtastic encrypts each packet's payload with **AES-256-CTR** under that key. The nonce is built from the
  packet ID and the sender's node number.
- The tracker is set to **full position precision**, so positions are exact. This is safe only because the channel
  key is private. The default public `LongFast` key (`AQ==`) is never used: Lykta flags "default key" channels, and
  sync refuses to start with a key shorter than 128 bits.
- Other families' radios relay these packets but cannot decrypt them.

**Known property:** Meshtastic channel encryption has **no message authentication**. Anyone holding the key can
forge packets, and a ciphertext can be altered without detection, also by someone without the key (see 8). Lykta treats positions as
"what the family's radios report", not as signed evidence.

### 3.2 From gateway to browser

- The gateway's MQTT uplink is set with **encryption on** and JSON off. The broker receives the same AES-CTR
  ciphertext as the radio link, wrapped in a Meshtastic `ServiceEnvelope`. (Meshtastic's default for custom brokers
  is encryption *off*. The setup guide forces it on, because otherwise positions would reach the broker in plain text.)
- Browsers connect to the broker over **WebSockets inside TLS** (`wss://<domain>/mqtt`), terminated by Caddy with a
  Let's Encrypt certificate.
- Gateways connect over **MQTT with TLS** on port 8883, with the same certificate. A plain listener on 1883 exists for
  boards that can't do TLS. It answers only on the server itself unless the operator opens it (`MQTT_PLAIN_BIND`), or on
  the home network when Lykta runs at home. Over 1883 the broker password travels in clear text, but the payload is
  still channel-encrypted.
- Meshtastic's firmware encrypts the connection to 8883 but **does not check who issued the certificate** (see 8).
- The browser decrypts with **WebCrypto** (AES-CTR). The key never leaves the device's JavaScript context.
- The gateway's family channel also has **downlink** on, for "Ask for position now" from anywhere: the browser
  encrypts a position request with the channel key, as a radio would, and publishes it to the family's topic. The
  gateway sends it out over LoRa and the tracker's answer comes back up like any other position. The request is sent
  from a made-up node number kept on that device, so the server sees a new node number in the header, nothing more.

### 3.3 Device-to-device sync

A family's devices keep places, settings and 14 days of history in step through the family's MQTT topic:

- **Key:** `HKDF-SHA256(ikm = channel key, salt = "lykta-sync-v1", info = family topic)` gives a 256-bit
  **AES-GCM** key. It is separate from the radio key, so sync messages can't be confused with radio packets.
- **Message:** `version (1 byte) ‖ random 96-bit IV ‖ AES-GCM(gzip(JSON))`. The message kind (`state`, `hello`,
  `data`) is the **associated data**, so a message can't be replayed under another kind. GCM authenticates every
  message: tampered or foreign messages are dropped.
- **What the server keeps:** one **retained** message per family, the latest encrypted settings (places, names,
  colours, tracker types, movement-alarm settings). Mosquitto keeps it in memory only (`persistence false`). A typical message is a few hundred bytes of
  ciphertext.
- **Convergence** uses counts only (positions and events per hour). A device sends data only when its count is
  strictly higher, so the exchange always ends.

### 3.4 Catch-up (optional, off by default)

Without it, a packet that arrives when none of the family's devices is connected is gone. A family can choose to have the
server hold on to its packets:

- **What is held:** the packets exactly as the gateway sent them, encrypted with the channel key, and when they arrived.
  Direct messages encrypted between two radios (`PKI`) are never held.
- **Where:** in the registrar's memory. It never writes them to disk, and holds them in memory locked with `mlock`, so the
  operating system can't swap them out either. That memory is left out of core dumps. If the system allows no locked memory,
  this isn't offered. As with every packet the server relays, short-lived copies pass through ordinary memory on the way in
  and out; hibernating the server or snapshotting its memory would save everything in it.
- **How long:** 48 hours by default. Deleted (and overwritten) when too old, at once when the family turns it off, and gone
  when the server restarts.
- **Who can fetch them:** only the family's own broker account, through topics below its own (`lykta/want`,
  `lykta/missed`). The choice itself is a retained message (`lykta/keep`) that says only on or off, and when it was chosen.
- **What it adds to the risk:** see 7. The packets are the same ones a live observer of the server could record. What
  changes is that they can also be read out afterwards, for up to 48 hours. AES-CTR packets aren't authenticated (3.1), so
  a dishonest server could alter, leave out or repeat them, as it can with live ones.

### 3.5 Groups of families

Families can lend each other their gateways. The group link (key in the URL fragment) holds a broker login for
`msh/grp/<random>/#` and a random 256-bit group key made in the browser. The server never gets the key.

- **Sealing:** everything on the group topic is AES-256-GCM encrypted with a key derived from the group key (HKDF), with
  the topic as associated data. Inside is the original radio packet, still encrypted with the family's channel key.
- **Tracker lists:** each family publishes the node numbers it wants passed on, under a pseudonym derived from its
  channel key and the group. The broker keeps the latest list in memory.
- **What members learn:** each other's node numbers and when one is heard. The gateway leaves out which gateway heard
  it and the signal strength. Members can't read positions, names or messages.
- **The gateway** needs Lykta's firmware (the `lykta-firmware` repository), because standard Meshtastic drops packets it has no key for. The
  app sends it the group's topic, the sealing key and the node numbers to pass on, as a retained message on the family's
  own topic, sealed with a key derived from the family key. It keeps them in memory only. It sees that a listed tracker
  is near, not where: it never gets the other families' keys. Everything a listed tracker sends is passed on, since the
  gateway can't tell a position from a message. The app only installs this firmware if Lykta's signing key (Ed25519) has
  signed it, so neither the server nor someone who gets into the place it is published can slip in another program.
- **Permissions:** the gateway has one connection, with the family's login, so every family may *send* to any group's
  packet topic but not listen to it. Group names are random and unsealed data is thrown away, so this lets someone who
  knows a group's name send noise, not read or forge anything.
- **Replay:** a member could record a packet and send it again, so apps accept only positions and battery reports, only
  for their own trackers, and only if the time inside the encrypted part is within 10 minutes. AES-CTR isn't
  authenticated (3.1), so a member could still damage or alter a packet, as anyone in radio range can.
- **Leaving** removes the family's list, but the link keeps working for anyone who has it. To shut someone out, the
  others make a new group.

## 4. The server

### 4.1 No accounts, no personal data

There is no sign-up and no login. The family's "login" is the channel key together with a broker credential:

- **Registrar** (`POST /api/families`) creates a random topic `msh/fam/<slug>` (10 base32 characters, about 50 bits)
  and a broker user with a random 192-bit password. It takes no input: no name, no e-mail, no phone number.
- The account lives only inside Mosquitto's dynamic-security file, as a username and a salted password hash.
- **Rate limits:** 5 per IP per hour, **in memory only**: no IP addresses are written. For the whole server, 200 per day
  and 2,000 in all (configurable); the day's count is kept in the broker's account file, so a restart doesn't reset it.
- **Accounts that are never used** are removed after 7 days. Until an account's first message, the file also holds the day
  it was made, and the registrar listens for that message without looking at its content. The date is then deleted.
- `/api/firmware` returns the latest stable Meshtastic version, fetched from GitHub by the server, so browsers don't
  contact GitHub themselves.

### 4.2 Family isolation

Each family gets a **role** whose ACL allows publish, subscribe and unsubscribe **only on `msh/fam/<slug>/#`**.

- Anonymous access is off (`allow_anonymous false`).
- Tested on the local stack: wrong-password and anonymous logins are rejected; subscribing to `#` or another
  family's topic is denied; a publish to another family's topic is not delivered.
- Even a family that learned another family's topic and password would still see only ciphertext.

### 4.3 Hardening

- **HTTPS everywhere**:
  - automatic Let's Encrypt
  - HSTS
  - `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`
  - COOP/CORP same-origin
  - a restrictive `Permissions-Policy`
- **Content Security Policy**: script and style hashes are generated at build time. `connect-src` allows only the
  app's own origin (plus an explicitly configured broker). `img-src` allows only the map tile hosts.
  `frame-ancestors 'none'`.
- **Containers**:
  - `read_only` root filesystems, `cap_drop: ALL` (the broker gets back only what it needs to drop privileges),
    `no-new-privileges`
  - log size caps
  - the broker admin listener only on the internal network
  - Caddy's admin API off
- **Logging**: Mosquitto logs errors and warnings only, with `connection_messages false`, so there is no record of
  who connected when. Caddy keeps no access log in the default config.
- **Host** (`bootstrap-server.sh`):
  - `ufw` allows 22, 80, 443 (TCP and UDP for HTTP/3), and 8883
  - `fail2ban` for SSH
  - unattended security upgrades
  - weekly image rebuilds
  - daily backups of the broker account file
- **Request limits**:
  - 4 KB bodies on `/api`
  - 16 KB MQTT packets
  - bounded queues and inflight messages per client
  - a broker memory cap

## 5. Data on the device

| Data | Where | Lifetime |
|---|---|---|
| Profile: broker address, topic, broker user/password, channel key(s) | `localStorage` | Until "Forget and delete history" |
| Positions, events, messages, places | IndexedDB (`lykta-<profile>`) | Positions and events older than 60 days are pruned; all deleted on "Forget" |
| Places tombstones (deleted places) | IndexedDB | 90 days |
| Learned trips (from, to, start/end time, duration, a thinned route) | IndexedDB, derived from positions; **not synced** | 365 days; deleted when learning is turned off or on "Forget" |
| Setup draft during the guide | `localStorage` | Until the guide finishes |
| WiFi password for the gateway | Sent to the radio over BLE/USB | **Never stored** |

Learned trips describe a routine ("leaves home around 07:40 on weekdays"), which predicts where someone will be. That
is arguably more sensitive than the raw history, so they get the same protection and more: they never leave the
device, not even through sync (each device derives its own from the history it has), and are not in setup links or
backups.

Data on the device is **not encrypted at rest** beyond what the operating system provides. A family that wants
that protection should rely on device encryption and a screen lock.

## 6. Sharing access

A second parent joins with a **setup link**. The link includes the broker address, topic, broker credentials,
channel key(s) and places:

```
https://<domain>/#setup=<base64url JSON>
```

- The data sits in the URL **fragment** (`#…`). Browsers never send the fragment to the server, so it does not
  appear in server logs.
- It is shown as a **QR code** so it can move phone to phone without passing through a messenger.
- **Anyone with the link has full access.** It should be treated like a house key. The same goes for the backup file
  from the setup guide.

## 7. What the server can still see (metadata)

Encryption hides content, not everything. Someone running or compromising the server can see:

- **That a family exists**, the topic name, and when its gateway and devices are online, from IP addresses and
  connection timing. (These are not logged by default, but a live observer sees them.)
- **The Meshtastic packet header**, which is not encrypted: sender and receiver node numbers, packet ID, hop count,
  channel hash, gateway ID, and the time each packet is received. From the timing and number of packets they could
  infer when a tracker is moving. **Not where.**
- **That a group exists**, how many families are in it, when something is passed on and by which family's gateway,
  which shows which families belong together. Not the node numbers in it.
- **With catch-up on:** the headers above for up to the last 48 hours, not only live. Someone who seizes or breaks into the
  running server could see which radios sent something during that time and when, and could keep the ciphertext.
- **Ciphertext sizes** of sync messages, which roughly reveal how much history a family has.

Others outside the server:

- **Map tile providers** (OpenStreetMap, OpenTopoMap, Esri) see the IP address and the map area each browser views,
  as for any web map. Self-hosting or proxying tiles removes this.
- **Anyone in radio range** sees the same unencrypted headers, can tell that a node is transmitting, and can roughly
  locate a transmitter with direction-finding equipment. This is a limitation of any radio tracker.

## 8. Limitations and open risks

- **The server delivers the code.** As with every web app, whoever controls the server could serve JavaScript that
  sends keys elsewhere. Lykta reloads into new builds automatically, so this risk is immediate. Mitigations:
  self-host, review changes before deploying, and keep the deploy pipeline private. A native app or signed builds
  would reduce this risk.
- **No key rotation in the app.** If a phone or setup link is lost, the family must redo setup with a new channel
  key on every radio. The operator can also reset the broker password (`scripts/family.sh`). A guided "change key"
  flow is planned.
- **No forward secrecy.** One long-lived channel key protects all past and future packets. Someone who records
  ciphertext today and gets the key later can decrypt it all.
- **Unauthenticated radio packets** (see 3.1): anyone with the key can inject fake positions. Someone in radio range
  **without** the key can also move one: if they can guess roughly where a tracker is, such as at home or at school, they
  can alter its packet so that the app shows a place they chose. This has been demonstrated. It can't be fixed in the app,
  because Meshtastic's channel encryption has nothing to check a packet against.
- **A member can disturb a group** (see 3.5). All members share one login and key, so one of them can publish made-up
  tracker lists, which can hide new families and make gateways pass on needless packets. Leaving a group doesn't shut
  anyone out: for that, the others make a new group. Only share a group link with families you trust.
- **Registration is open** by default. Anyone can create accounts up to the limits (4.1), and someone with many addresses
  could fill them, so that new families are refused until unused accounts are removed. Existing families are not affected.
  Accounts can be listed and removed with `scripts/family.sh`, and registration can be closed.
- **Plain MQTT on 1883**, if enabled, exposes the gateway's broker password to anyone on the path.
- **Gateways don't verify the server on 8883.** An attacker who controls the network between a gateway and the server can
  present any certificate and capture the gateway's broker login. With it they can disturb the family's connection and
  see packet headers, but not positions or synced data, which are encrypted with the family key.
- **Gateway downlink** lets anyone who can publish to the family's topic (the family's devices, and whoever runs the
  server) make the gateway transmit. Without the channel key they can't write new packets the radios accept, but they
  could replay old ciphertext or use up the gateway's airtime. Admin commands are not affected: they are public-key
  encrypted with short-lived passkeys (section on remote administration in `radio.js`).
- **Not externally audited.** The cryptography uses standard primitives (WebCrypto AES-CTR, AES-GCM, HKDF) and no
  custom ciphers, but no third party has reviewed the design or the code.
- **Not yet verified on real hardware:** Bluetooth/USB radio configuration, and push notifications on a real phone.
  The protocol, encryption, family isolation, TLS and sync were tested against a local deployment and Meshtastic-format
  test data.

## 9. Design principles, in one list

1. The key is made on the family's device and stays there and on their radios.
2. The server relays and forgets. It keeps only what it needs to route: account hashes and one encrypted settings
   message in memory, and only if the family asks for it, encrypted packets in memory for up to 48 hours.
3. There is nothing about users to leak: no names, no e-mails, no phone numbers, no logs of who connected when.
4. Each family is walled off by broker ACLs, and by cryptography if the walls fail.
5. Standard, boring cryptography, used through the browser's built-in WebCrypto.
6. Be honest about metadata and limits.
