# A new conference

Everything about one conference is in `event/`.

| File | What to put in it |
| --- | --- |
| `config.ts` | Names, dates, networks, rooms, access points, front page text. Every field has a comment in `lib/event-types.ts`. |
| `schedule.json` | The JSON export of pretalx or frab, as it is. Leave it as `{"schedule":{"conference":{"days":[]}}}` for no room counts. |
| `challenges.ts` | The scavenger hunt. |
| `findings.json` | The wall of shame and fame. Start with `{"entries": []}`. |
| `extras.tsx` | Pages only this conference has, like a slide deck. |
| `pcaps/` | Packet captures to give away. List them under `pcaps` in `config.ts`. |

## Access points and rooms

Access points are listed by **serial number**, because names change while you
build and serial numbers don't. `diagnose wireless-controller wlac -c wtp` on
the FortiGate lists them.

- `x` and `y` place the marker on a 1000 by 800 map. Draw the rooms of each
  floor as rectangles on the same grid under `floors`.
- `talkRoom` says which room's sessions this access point counts for. Leave it
  out for hallways.
- `talkRooms` connects the room names in the schedule to those keys. If two
  rooms share an access point, give them the same key and list it under
  `sharedTalkRooms`. The site then says that they share a number, and doesn't
  pretend to tell them apart.

## Packet captures

`diagnose sniffer packet <interface> '<filter>' 6 0 l` on the FortiGate prints a
capture as text. `python3 tools/sniffer2pcap.py in.txt out.pcap` makes a file
that Wireshark opens. Capture broadcasts, DHCP and the like, never people's
sessions.

## Bringing in changes from noc-kit

Your copy and noc-kit share everything outside `event/`, so changes merge
cleanly as long as you keep your own changes in there:

```sh
git remote add kit <address of noc-kit>
git fetch kit && git merge kit/main --allow-unrelated-histories
```

When git asks about a file in `event/`, keep yours.
