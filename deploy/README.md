# Hosting Lykta

One small server runs everything: the web app, the MQTT broker and a tiny account service. Families need no login and
the server never sees a position: radios encrypt packets with the family key before they leave the house, and the
broker only forwards them.

```
               ┌──────────────────────────── your server (Docker) ─────────────────────────────┐
browsers ──443─▶ Caddy  ── /       static app (HTTPS, automatic Let's Encrypt certificate)     │
               │        ── /mqtt   ──▶ Mosquitto :9001 (WebSockets, internal)                  │
               │        ── /api/*  ──▶ registrar :8080 (family accounts, firmware check)       │
gateways ─8883─▶ Mosquitto (MQTT over TLS, same certificate)  ·  1883 plain MQTT (off)          │
               └───────────────────────────────────────────────────────────────────────────────┘
```

## What makes it secure

- **No personal data.** A family account is a random name (`msh/fam/k3x9q2m7ab`) plus a password hash. Positions are
  end-to-end encrypted by the radios (AES-256); the broker can't read them and keeps nothing on disk
  (`persistence false`). The only thing it holds, in memory, is each family's latest encrypted settings message used
  by device sync (a few hundred bytes of ciphertext). Families can also choose [catch-up](#catch-up-memory-only).
  No access logs, no connection logs.
- **Families are isolated.** Each account may only publish and subscribe below its own topic. Wildcards such as
  `msh/fam/#` are refused, so a family can't even see when another family's radios are active. Nor can it disconnect
  another family's gateway by using the same device name (`mosquitto/own_names.c`).
- **HTTPS everywhere**, HSTS, a strict content security policy (scripts only from the site itself, with hashes), no
  referrer, no framing. Gateways connect over TLS (8883) by default.
- **Abuse limits:** new families and groups are limited to 5 per IP per hour, 200 per day and 2,000 in all
  (`MAX_FAMILIES_TOTAL`); packets are capped at 16 KB, connections and memory are bounded. An account that is never used
  is removed after 7 days (`UNUSED_DAYS`). Until its first message, the account file holds the day it was made, nothing
  else; that is deleted when it is used. **Close registration (`REGISTRATION=closed`) once your family is set up**,
  unless others should be able to join: then only you add families.
- **Least privilege containers:** read-only filesystems, all Linux capabilities dropped except the few needed,
  `no-new-privileges`, non-root processes. Only ports 80, 443 and 8883 are published (and 1883 if you open it).
- **Server:** firewall, automatic security updates with nightly reboot when needed, fail2ban for SSH.

## What makes it stable

- Every container restarts on failure and on boot, and has a health check. The account service exits (and is
  restarted) if it loses the broker for 2 minutes.
- Certificates renew automatically; the broker reloads the renewed one by itself.
- Logs are size-capped, memory is capped per service, nothing grows without bound.
- Updates don't break open apps: they notice the new version and reload when it's safe (never during setup or while
  writing to a radio).
- Weekly rebuild with fresh base images (security fixes for Caddy and Node), daily backup of accounts. Mosquitto stays at
  the version given in `mosquitto/Dockerfile`, because `own_names.c` depends on it: look for new versions now and then,
  and follow the note there. The build tries the add-on and stops if it no longer works.
- Gateways reconnect on their own after any restart; the app reconnects too.

## Set up a server

You need a small Linux VPS (1 vCPU, 1 GB RAM is plenty for hundreds of families; Debian 12 or Ubuntu 24.04) and a
domain name pointing to it (an `A` record, and `AAAA` if it has IPv6), e.g. `track.example.org`.

1. **Prepare the server** (once, as root):
   ```bash
   scp deploy/scripts/bootstrap-server.sh root@track.example.org: && ssh root@track.example.org bash bootstrap-server.sh
   ```
2. **Copy Lykta to it** from this folder on your computer:
   ```bash
   deploy/scripts/deploy.sh root@track.example.org
   ```
   The first run copies the files and stops because there's no configuration yet.
3. **Create the configuration** on the server (generates the admin password):
   ```bash
   ssh root@track.example.org 'cd /opt/lykta/deploy && scripts/setup-env.sh track.example.org you@example.org'
   ```
4. **Start it:** run `deploy/scripts/deploy.sh root@track.example.org` again. After a minute,
   `https://track.example.org` shows the welcome screen with a valid certificate.

## At home

Lykta also runs on a Raspberry Pi or another small Debian computer at home, if you already have a proxy that handles HTTPS
for your domain. Copy the project there and run, in `deploy/`:

```bash
sudo scripts/home.sh track.example.org 192.168.0.10 192.168.0.20
```

The addresses are your domain, the proxy and this computer. The page is then on port 8091 (only for the proxy) and
gateways at home connect to port 1883. Run `sudo scripts/home.sh` without addresses to update.

- **The proxy** sends the domain to `http://192.168.0.20:8091`, passes on WebSockets, and sets `X-Forwarded-For` and
  `X-Forwarded-Proto`. Without WebSockets the page opens but never connects.
- **Don't open 1883 in the router.** The login isn't encrypted there.
- **Other families' gateways** can connect after `sudo scripts/home.sh open-gateways`. Then forward port 8883 in the router
  to this computer, and let it through its firewall if it has one. That port is encrypted. New families get it as their
  gateway's address; gateways already set up at home keep using 1883. If your internet address changes now and then, the
  domain has to follow it (a `CNAME` to a dynamic DNS name), or everyone's gateway loses contact.
- **A firewall of your own** that blocks forwarding also blocks Docker: containers then can't reach the internet, and the
  build stops. Allow the bridge `lykta0` out, and only the proxy in.
- **When your family is set up**, set `REGISTRATION=closed` in `.env` and update, so nobody else can create one.

With Home Assistant you can use [the app](../homeassistant/lykta/DOCS.md) instead: one install, nothing to set up here.

## Updating

Change the code, then run `deploy/scripts/deploy.sh root@track.example.org`. It backs up accounts, rebuilds and restarts
only what changed. Gateways reconnect within seconds; open apps pick up the new version by themselves.

## Families

```bash
ssh root@track.example.org 'cd /opt/lykta/deploy && scripts/family.sh list'
```

- `scripts/family.sh add [name]` creates an account by hand (prints topic, username, password); use it when
  registration is closed, and enter those under *Server settings* in the setup guide.
- `scripts/family.sh reset <name>` gives a family a new password, e.g. if their setup link leaked. Their gateway then
  needs the new password (Settings → Set up another radio → Home gateway) and devices a new setup link.
- `scripts/family.sh remove <name>` deletes an account.

Groups (families sharing gateways) are separate accounts named `grp-…`, created from the app while registration is open.
Families may send to groups' packet topics but not listen to them. Families created before this get the permission when
the registrar starts.
`list` shows them and `remove grp-…` deletes one.

## Catch-up (memory only)

Families can choose to have their encrypted packets held for up to 48 hours, so that positions sent while nobody had
Lykta open aren't lost. It is off for every family until they turn it on. The registrar holds the packets in its own memory
and never writes them to disk: at most 2 MB per family and 64 MB in all, oldest deleted first.

A computer can move memory to disk by itself (swap). The registrar prevents that: it asks the system for memory that is
locked against it (`mlock`, in `registrar/locked.c`) and left out of crash dumps, and holds the packets and their times
only there. Nothing has to be set up on the server, and swap can stay on. If the system doesn't allow any locked memory,
catch-up isn't offered; `docker compose logs registrar` says which it is.

Hibernation, and snapshots of a virtual machine that include its memory, save all memory to disk, also this: avoid them.

Set `CATCH_UP_HOURS` in `.env` to change the 48 hours, or to `0` to not offer it.

To test the server side, build `locked.node` (the command is in `registrar/locked.c`) and run
`MQTT_URL=… ADMIN_PASSWORD=… node --test catchup.test.mjs` in `registrar/`, against a broker of its own.

## Backups and restore

`scripts/backup.sh` (daily at 03:30 via cron) writes `deploy/backups/lykta-<date>.tar.gz` with `.env` and the
account database; the last 30 are kept. Copy them off the server now and then. To restore on a new server, run steps
1–2, unpack the archive in `/opt/lykta/deploy`, and run step 4. Certificates are re-issued automatically.

## Gateways and TLS

The guide sets home gateways to `track.example.org:8883` with TLS. If a gateway can't connect (older firmware or a
board short on memory), set `GATEWAY_ADDRESS=track.example.org:1883`, `GATEWAY_TLS=false` and `MQTT_PLAIN_BIND=0.0.0.0` in
`deploy/.env`; packets stay end-to-end encrypted either way, only the gateway's broker login then travels unencrypted.

Plain MQTT (1883) used to be open by default. **Before you update an older server**, check whether a gateway still uses
1883: it can't connect afterwards, unless you set it to 8883 with TLS or set `MQTT_PLAIN_BIND=0.0.0.0`. Remove the old
firewall rule with `ufw delete allow 1883/tcp`.

Radios encrypt the connection to 8883 but don't check who issued the certificate. Someone who controls the network between
a gateway and the server could therefore pose as the server and get the gateway's broker login. That lets them disturb the
family's connection and see when radios send, but not read positions, which need the family key.

## Monitoring

`docker compose ps` shows health. For alerts, point a free uptime monitor (e.g. UptimeRobot, or Uptime Kuma on
another machine) at `https://track.example.org/api/healthz`: it answers 200 only when the account service is connected
to the broker.

## Load testing

`scripts/bench.sh` measures what this server can carry, with the stack running:

```bash
scripts/bench.sh broker            # simulated families: gateway + trackers + open apps, ramped up
scripts/bench.sh web               # simulated first and returning visits to the app
```

The broker test adds temporary `bench-…` families and removes them afterwards; it stops at the first step where
messages are lost, connections fail or the 99th-percentile delivery time passes 1 s. Run `docker stats` alongside
to see which container gives out first. Options (`--steps`, `--browsers`, `--trackers`, `--interval`, `--hold`)
are listed at the top of `registrar/bench.mjs`.

Measured on a Mac (M2) with each server container held to **1 CPU** and the memory limits above, roughly a small VPS:

| Test | Result |
|---|---|
| Broker: families (3 trackers, 2 open apps, a position every 30 s) | 2,400 families / 7,200 connections with no limit reached: p99 delivery 2–3 ms, 0.02 % lost, 15–43 MB memory |
| Web: returning visits (page only, files cached) | about 1,500 per second, p99 under 150 ms at 100 at once |
| Web: first visits (352 KB compressed) | about 50 per second; Caddy's CPU is the limit (it compresses each file for each visit) |

The broker's own limit in this setup is `max_connections 5000` per listener (mosquitto/entrypoint.sh): about
2,500 families with two open apps each. On a real server, the network link usually runs out before the CPU does.

## Larger installations: several brokers

One broker holds a few thousand families. Beyond that, run extra brokers on other machines and let the main
server spread new families over them. It is a fixed set you choose, not automatic scaling:

1. Point a host name (e.g. `b.track.example.org`) at a new machine and run `scripts/bootstrap-server.sh` there.
2. From your computer: `scripts/deploy-broker.sh user@machine b.track.example.org`. It asks for the main server's
   `ADMIN_PASSWORD` and starts Caddy (certificate, `wss://…/mqtt`) and Mosquitto there (`deploy/broker/`).
3. On the main server, add the host to `BROKERS=` in `deploy/.env` and redeploy (`scripts/deploy.sh`), so the
   registrar knows it and the app's Content-Security-Policy allows it.

Each new family goes to the reachable broker with the fewest families; the setup guide then writes that broker into
the home gateway and the setup links. Existing families stay where they are. `scripts/family.sh list` shows families
per broker, `add --broker <id>` places one by hand, and `/api/healthz` says whether each broker is up. Back up
`deploy/broker/.env` and `deploy/broker/data/mosquitto/dynamic-security.json` on each broker machine too.
