# Trips: sharing a child's tracker with a teacher for a day

Status: **the version for when there is mobile coverage is built, but not tried on a real tracker.** It was tested on
29 December 2026 with simulated radios against the local server (Meshtastic 2.7.26). *Without mobile coverage* is not
built. It is marked *Beta* in the app (`TripBeta.svelte`) until then. Points marked **[test]** are assumptions that must be tried on a real tracker before a real trip.

The code: `src/lib/mesh/trip.js` (links, sealing, connection), `src/lib/trips.svelte.ts` (what is shared and followed),
`planTripStart` and `planTripBack` in `src/lib/mesh/radio.js`, and `src/lib/components/Trip*.svelte`.

## What it should do

A class goes on a trip. Before leaving, each family shares its child's tracker with the teachers. A teacher carries a
gateway in the backpack (a radio with WiFi and Lykta's firmware, on the phone's hotspot).

| Who | Sees |
|---|---|
| Teachers | Every shared child, during the trip |
| A parent | Their own child, as always |
| Other parents | Never someone else's child. As in a group, they can see radio numbers and when one is heard |
| The server | Nothing it can read |

The teacher never gets the family's key, and so never sees the family's other trackers, places or history.

**Not goals:** replacing head counts, letting parents follow without mobile coverage, or teachers changing settings on a tracker.

## The idea

A trip is a **group** (`src/lib/mesh/group.js`) plus **one new key per child**.

- The group already lets the teacher's gateway pass on trackers it can't read, and gets them to the right family.
- The new key, the *trip key*, lets the teachers read one child's positions. It is random, made on the parent's device,
  used for one trip and known only to that family and the teachers.

### The trip key goes in a second channel on the tracker

| Channel on the tracker | Normally | During a trip |
|---|---|---|
| 0, the family's | Positions on | Positions **off** (precision 0), key unchanged |
| 1, the trip's | Unused | Trip key, positions on (precision 32) |

Meshtastic sends a tracker's position on the *first* channel that has a precision above 0, and only there
(`PositionModule::sendOurPosition`). Changing two channels is therefore enough to start, and to go back.

The family's key stays on the tracker, so its Bluetooth PIN and the parents' right to change it remotely stay as they
are. If something goes wrong halfway, the tracker still belongs to the family. Battery reports stay on the family's
channel, so only the family sees them.

### Ways that were rejected

| Alternative | Why not |
|---|---|
| Give the teacher the family's key | Shows the whole family, and can only be undone by setting up every radio again |
| One key for the whole trip | Every parent could then see every child |
| Replace the family's key on the tracker | A failed step could lock the family out of its own tracker |
| The parent's phone passes positions on | Stops when the phone sleeps or Lykta is closed |
| The server passes positions on | The server would have to be able to read them |
| A permanent key of its own for each tracker | No visit needed to start, but one to stop, and home gateways couldn't read the tracker in daily life |

## How it works for people

**The teacher, a week before**
1. Has set up the school as its own family in Lykta, with the backpack gateway. (Once.)
2. Creates a trip: name, start and end. Gets a **parent link** to send out and a **staff link** for the other teachers.

**The parent, the evening before**
1. Opens the parent link in the Lykta the family already uses. It shows the trip's name, its end and what the teachers will see.
2. Picks the tracker, and the name the teachers should see (first name by default).
3. Connects to the tracker over Bluetooth or USB. Lykta changes the two channels, reads them back and says it's done.

**During the trip**
- The teacher has a list of the children, sorted with the ones not heard from longest first, and the map.
- The parent sees their own child live on the map, marked "Shared with *Class 4B* until 16:00". The path is: tracker →
  the teacher's gateway → the phone's hotspot → the server → the parent. The parent can be anywhere, and doesn't need a
  gateway of their own.
- If the child is out of the gateway's range, both the teacher and the parent stop getting new positions. Lykta shows how
  old the last one is.
- If the teacher's phone loses mobile coverage, the parents stop getting new positions. The teacher can still see the
  children with a radio on Bluetooth, see *Without mobile coverage*.

**Afterwards**
- When the end has passed, the parent gets a message and a card that stays until the tracker has been changed back.
- The teachers' devices delete the trip's keys, positions and names on their own.

### What we must say plainly

> The teachers' Lykta stops showing your child when the trip ends. The sharing itself only ends for certain when you have
> connected to the tracker and changed it back.

A tracker has no timer for this. Someone who saved the trip key could read positions until the tracker is changed back,
but never anything from before or after.

## Technical design

### Links

Both are in the URL fragment, which is never sent to the server. A new name (`#trip=`) keeps older versions of Lykta from
taking a trip for an ordinary group.

| Field | Meaning | Parent link | Staff link |
|---|---|---|---|
| `b t u p k` | As in a group link | yes | yes |
| `n`, `s`, `e` | Name, start, end | yes | yes |
| `r` | Region, speed (preset) and frequency slot | yes | yes |
| `pk` | The trip's public key (ECDH P-256) | yes | yes |
| `h` | SHA-256 of the end code, so that everyone can check it | yes | yes |
| `sk` | Its private key. The end code is derived from it | **no** | yes |

The staff link opens every child's position, so it is shown separately, with a warning.

### Messages, on the trip's own group topic

| Topic | Kept by the broker | Contents |
|---|---|---|
| `<trip>/r/<member>` | yes | The family's list of trackers to pass on. As today, but only the shared ones |
| `<trip>/p` | no | A packet passed on. As today |
| `<trip>/s/<member>` | yes | **New.** Shares: node number, shown name, trip key, time, and the family's proof |
| `<trip>/x` | yes | **New.** The end code: a teacher has ended the trip early |

Everyone with a link uses the same account, so everyone can send on every topic. `<member>` is therefore a hash of a
*proof*: a secret made from the family's key and the trip's topic, sent only inside `s`, where the teachers alone can read
it. The teachers' Lykta ignores a share whose proof doesn't match its topic, so nobody can speak for another family.

`s` is sealed twice: to the trip's public key (a one-time ECDH key, HKDF-SHA256, AES-256-GCM, bound to the topic and the
member), and then with the group's key like everything else. Other parents can open the outer layer only.

The broker forgets kept messages when it restarts. Parents' devices send theirs again when Lykta is opened, and
teachers' devices store the shares they have seen until the trip ends.

Lykta may only connect to its own server (its content security policy), so families and teachers must use the **same Lykta
server**. The parent's Lykta checks that the trip can be reached, and hasn't been ended, before it touches the tracker.

A group account can already use everything under its own topic, so **the server needs no new permissions**.

### In the parent's Lykta

- `shares` in `tracker.js`, synced between the family's devices like `group`: the link, the tracker, the trip key and
  whether the tracker has been changed, and changed back. The key is saved before the tracker is touched, so an
  interrupted change can be finished or undone. "Our gateway comes along" is synced the same way.
- One connection per trip, beside the one for the family's group.
- Trip keys are tried on packets passed on, each only for its own tracker.
- "Ask for position now" is hidden while shared: it goes out on the family's channel, where positions are off.

### At home, with the trip key on

The family's gateway can't read channel 1, so the child would vanish from the map between the evening before and the trip.
With Lykta's firmware this can be solved **without changing the firmware**, because it passes on any listed tracker it
can't read:

- In an ordinary group: also list our *own* shared tracker in the gateway's settings. (`wanted()` leaves out our own.)
  Its packets come back to us through that group.
- Not in a group: give the gateway the trip as its group until the tracker has been changed back.

A family in an ordinary group doesn't pass on the other children for the trip, since the firmware handles one group at a
time. The trip relies on the teacher's gateway anyway.

With standard firmware on the home gateway, the child is only visible through the teacher's gateway. Lykta says so and
advises changing the tracker just before leaving.

### Changing the tracker

In `radio.js`, two new plans using the existing `applyPlan`, which reads back and checks channels:

1. **Start:** check that channel 1 is free, and that region, speed and slot match the trip. If they don't match, stop and
   explain; never change them silently. Write channel 1, then channel 0 with precision 0, in one transaction.
2. **Back:** write channel 0 with precision 32, then switch off channel 1.

For these steps `stepStored` also compares the precision, not only key and name.

Doing this from a parent's own radio nearby (remote administration) can come later.

### In the teacher's Lykta

- Positions from before the trip's start are thrown away, so sharing the evening before doesn't show where a child lives.
- Every new child waits for a yes. So does one whose key has changed.
- A tracker claimed by two families, or a name that comes twice, is pointed out, and left out of "Accept all".
- At most 200 families. When more come, the oldest that hasn't been accepted makes room, and the teacher is told. An
  accepted child is never pushed out, and is always passed on by the teacher's gateway, whatever the lists say.
- Each packet number counts once per child, for the whole trip, see *Changed positions*.
- Shared children are kept **apart from the school's own trackers**: never in its synced settings, history or trips.
- Keys and positions are removed at the end of the trip, also if Lykta was closed then (checked at start).
- The teachers' `sk` is stored on their devices, as the family's key is today.

### Without mobile coverage

The teacher carries a second radio, connected to the phone over Bluetooth (for example one with an nRF52 chip, which has
a long battery life). It hears the children itself, so nothing goes through the internet. The backpack gateway can't do
both: on ESP32 boards, WiFi turns Bluetooth off.

The radio needs no trip keys. The firmware also hands the phone broadcasts it can't read, still encrypted
(`RoutingModule::handleReceivedProtobuf`, then `MeshService::handleFromRadio`), and Lykta has the keys. So the 8 channels of a
radio don't limit the number of children, and a lost radio gives nothing away. Its rebroadcast mode must be `ALL`.

What has to be built:
- `decodeFromRadio` drops packets that are still encrypted. They must be tried with the trip keys instead.
- Lykta uses one connection at a time today. Here it needs the server and the radio together, without showing a position twice.
- `service-worker.ts` deliberately caches nothing, so Lykta can't be opened without internet. The app itself must be saved
  on the phone, with a safe way to update it.
- The map background comes from the internet. Without it, show direction and distance from the teacher. A saved map of the
  area needs a map source that allows downloads, which OpenStreetMap's own servers don't.

Another way, with no second radio: the phone reads the gateway over the hotspot's own WiFi (`HttpConn`, `https://<address>`).
But then the teacher must find the radio's address and accept its certificate in the browser, so it is only a fallback.

### Radio traffic with a class

Calculated for a position of about 65 bytes, before other radios repeat it:

| 25 trackers, all moving | LongFast (about 0.7 s each) | MediumFast (about 0.2 s each) |
|---|---|---|
| Every minute ("battery", the usual choice) | about 30 % of the time | about 9 % |
| Every 4 minutes ("long life") | about 8 % | about 2 % |

Trackers hold back their positions when the channel is 40 % busy, and repeats can multiply the numbers. So on LongFast,
a class **can't** use the usual one-minute setting. Lykta should suggest "long life" when the tracker is changed for the
trip, and put the old setting back afterwards.

## Privacy and safety

- **The parent link leaks:** the finder sees radio numbers and when they are heard, and can do what is said about parents
  below. No positions. The teacher approves each child in the list before it counts.
- **The staff link leaks:** the finder sees every child until the trackers are changed back. The teacher ends the trip,
  and Lykta tells all parents to change back at once.
- **A parent is tricked by a false trip:** the sharing screen names the trip and says to accept only links that came
  straight from the teacher.
- **A parent pretends to be another family:** they can't change that family's share, but can add a made-up child with the
  same name or tracker number. It is pointed out to the teacher, who has to ask the family. Which one is real can't be
  decided by Lykta. They can also remove a share from the server; teachers who have already received it keep it, but another
  teacher gets it only when the family opens Lykta again.
- **Someone floods the trip:** whoever has the parent link can send any number of made-up shares. The teacher is told, but
  only a new trip with a new link stops it.
- **Changed positions:** Meshtastic encrypts packets but doesn't protect them against changes (AES-CTR). Someone with the
  parent link who roughly knows where a child is can turn a recorded packet into one that says another place and time,
  without the trip key. It has to use the same packet number, so the teachers' Lykta takes only the first packet with a
  number, and warns if another one says something else. **What is left:** a packet the teacher never got, because Lykta was
  closed or without coverage, can still be changed and sent later. The parent's Lykta remembers the numbers only while it is
  open. Closing this for good needs signed positions, which means a change in the trackers' firmware.
- **Forged positions:** as with a family's key, whoever holds a trip key can also make up positions for that child.
- **Responsibility:** the school decides to collect children's locations, so it needs a legal basis, information to the
  parents and a routine for deletion. This has to be checked with someone who knows data protection before a real trip.
- **Words in the app:** always the age of a position, never "safe" or "everyone is here".

## Try first, with the X1

1. **[test]** With precision 0 on channel 0 and 32 on channel 1, positions arrive only with the trip key.
2. **[test]** Battery reports still arrive with the family's key.
3. **[test]** Changing back works, also after the tracker has been restarted or has run out of battery.
4. **[test]** The gateway passes on the family's own tracker when it is listed and can't be read.
5. **[test]** A Heltec on a phone hotspot reaches the server and reconnects after losing coverage.
6. **[test]** Two gateways hearing the same tracker give one position, not two.

7. **[test]** A radio on Bluetooth hands over positions it has no key for.

If 1 fails, the design has to change.

## Order of work

Steps 2 to 4 are done with simulated radios. Step 1, and step 3 on the X1, wait for the tracker.

| Step | Contents | Done when |
|---|---|---|
| 1 | The tests above, by hand | All seven have an answer |
| 2 | Links, sealing, trip keys, several group connections | One child can be shared between two made-up families on the local stack, and a third family sees nothing |
| 3 | The parent's flow, changing back, reminders | It works on the X1, also when interrupted halfway |
| 4 | The teacher's list and map, deletion at the end | A made-up class of 25 works on a phone |
| 5 | Without mobile coverage: radio on Bluetooth, Lykta saved on the phone | The teacher's list keeps updating in flight mode with Bluetooth on, also after Lykta is closed and opened |
| 6 | A real trial with two or three families | Agreed with them first |

Later, if wanted: a warning when a child is far from the teacher, and changing the tracker through a parent's radio.

## Decisions to make

| Question | Suggestion |
|---|---|
| How long do teachers keep positions? | Deleted when the trip ends, with no history |
| Can a trip be longer than a day? | Yes, up to 7 days, for camps |
| May teachers see the battery level? | Not in the first version |
| What about parents with an iPhone? | They need the Bluefy browser, or help from someone with Android or a computer. Safari can't connect to radios |
