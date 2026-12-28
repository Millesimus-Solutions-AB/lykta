# Lykta

## Get started

1. Start the app and turn on **Show in sidebar**.
2. Open **Lykta** in the sidebar and choose **Set up my family**. The guide sets up your home gateway and trackers.

**You need Home Assistant on an https address, also at home.** To follow the trackers when you're out, it has to be
reachable from outside too. Only `http://homeassistant.local:8123` isn't enough.

You also need at least one tracker, and a home gateway: a Meshtastic radio with WiFi that stays at home.

Why https: your family's key is only used on your own phones and
computers, and browsers only allow that on secure addresses. On `http://homeassistant.local:8123` Lykta shows a message
instead. The radios are connected by USB or Bluetooth to the phone or computer you use, not to Home Assistant, in Chrome
or Edge. If the sidebar can't reach a radio, use Lykta on an address of your own (below).

## Other phones

In Lykta: **Settings → Share setup link**. Send the link privately. On the other phone, open Lykta in Home Assistant,
choose **My family is already set up** and paste it. Everyone needs their own login to Home Assistant; they don't have to
be administrators.

## Configuration

- **Gateway address**: where the home gateway finds this machine. Empty means this machine's own address. Give the
  machine a fixed address in your router, otherwise the gateway loses it when the address changes.
- **Own web address**: only if you also show Lykta on a domain of your own.
- **Let anyone create a family on your own web address**: off by default. It is always possible in the sidebar.

## Network

- **1885** (port 1883 in the app): home gateways connect here, on your home network. The traffic is encrypted by the
  radios, but the gateway's login isn't, so don't open this port in your router. It's 1885 because the Mosquitto app
  often uses 1883. If you change it, change it in the gateway too.
- **8091** is closed by default. Open it only for a proxy that adds HTTPS, such as the NGINX app. The proxy has to pass
  on WebSockets. Then fill in **Own web address**.

## Groups

Groups, where families pick up each other's trackers, don't work in this app yet. They need every family's gateway on the
same Lykta server, and here each family has its own.

## What is stored

Accounts (a random name and a password hash) in the app's own folder, which is part of Home Assistant's backups. No
positions: history stays on your phones and computers.

The setup guide may offer to hold on to positions sent while nobody had Lykta open. They stay encrypted, are held in memory
only and are deleted after 48 hours. The choice is off unless you turn it on, and it isn't offered if Home Assistant's
computer uses swap on its disk, because memory could then be saved there.

## If something doesn't work

- **The home gateway doesn't come online**: look in the app's **Log**, which says which address gateways should use.
  Check that the gateway is on the same network and that the WiFi doesn't separate devices from each other.
- **The app doesn't start**: it says why in the log. Turn on **Watchdog** to have it restarted by itself.
