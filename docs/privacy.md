# Whose data this is

A conference network's logs say which device was where, when, and which names it
looked up. Even without anyone's name in them, that can point at a person: the
phone that was in the workshop room at 11:00 and in the front row at 14:00 is
one phone.

Decide these four things before doors open. They are the `privacy` settings in
`event/config.ts`.

| Setting | Starts as | What it means |
| --- | --- | --- |
| `maskDevices` | on | The collector swaps device names and hardware addresses for made-up ones **before a line is stored**. There is no unmasked copy. |
| `publishLogs` | on | Anyone can search and download the log files. |
| `tracker` | on | Anyone who knows a device's inside IP, name or address can see its trail. There is no list of devices. |
| `socialPanel` | off | Totals for dating and adult sites. Counts only, and people will still talk. |

## What masking does, and what it doesn't

The same device gets the same made-up name and address everywhere, so trails,
counts and the scavenger hunt still work. The key behind it is `MASK_KEY`. Keep
one key for the whole conference, and **delete it afterwards**: without it,
nobody can check whether a real address belongs to a made-up one.

Masking does not hide:

- **Where a device was.** Someone who saw you sit down at 14:00 can look for a
  device that arrived at 14:00.
- **What it looked up.** Site names stay in the lines.
- **Page addresses.** If your firewall's web filter logs full addresses, they
  can hold search terms and account names. Leave `extended-log` off on the
  profile unless you need it.

## Before you publish

- **Say so in advance:** on the website, on a sign at the door, and on the page
  people see when they join. Say what is logged, that it will be public, and how
  to stay out of it.
- **Give people a way out:** a second network name that isn't logged, or
  "use your phone's own connection".
- **Ask who else has a say:** the conference, the venue, whoever lent you the
  equipment, and in many places the law. This page isn't legal advice.
- **Think about after:** an archive is forever once somebody has downloaded it.

## Before you make your repo public

`bun run leak-check words.txt` looks for keys, serial numbers, hardware
addresses and public IPs, and for every word you list. Check the git history
too: what you deleted is still in it. Starting a new repo from a clean copy is
safer than flipping an old one.
