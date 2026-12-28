# Changelog

## 0.1.2

New:

- Your own time between positions for each tracker, from 5 minutes to 24 hours. Longer times save battery.
- Trackers tell their battery level every 30 minutes. Set a tracker up again to turn this on.
- Catch-up: a family can choose to have its encrypted positions held in memory for up to 48 hours, so positions sent while
  nobody had Lykta open aren't lost. Off by default and never written to disk.
- Trackers that have gone quiet turn grey, and say when they were last heard.
- A deleted place can be brought back.

Fixed:

- The map and alerts could stop while Lykta still said it was connected.
- A setup link asks before it replaces the family on a device. If you switch, the old family is deleted from the device.
- "Delete everything" left some things behind.
- Radio setup notices more settings that were lost on the way, and sends them again.
- A gateway can't be disconnected by another family that uses its name.
- Speed and direction from trackers, map labels that overlapped, wrong addresses, and better Swedish.

## 0.1.1

- Says clearly when a family was set up on another Lykta server.
- Explains that groups with other families don't work in Home Assistant yet, instead of offering them.
- Looks for new radio firmware again after 20 minutes if GitHub is busy, not after six hours.
- The guide says first that Home Assistant needs an https address.

## 0.1.0

- First version.
