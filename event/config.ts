import type { EventConfig } from "../lib/event-types";

/**
 * Patch Bay is a made-up conference. It comes with the kit so there is
 * something to look at before you have a network. Everything here is invented:
 * the hotel, the people, the serial numbers and the logs.
 *
 * To run your own, edit this folder. docs/new-year.md walks through it.
 */
export const event: EventConfig = {
  name: "Patch Bay 2030",
  tagline: "a made-up conference, so you have something to look at",
  longName: "Patch Bay, the made-up network conference",
  venue: "Lantern Street Hotel, Exampleton",
  banner: String.raw`
  ___      _      _      ___
 | _ \__ _| |_ __| |_   | _ ) __ _ _  _
 |  _/ _' |  _/ _| ' \  | _ \/ _' | || |
 |_| \__,_|\__\__|_||_| |___/\__,_|\_, |
                                   |__/`,
  startsAt: "2030-05-18T09:00:00-04:00",
  endsAt: "2030-05-19T18:00:00-04:00",
  timeZone: "America/New_York",
  siteUrl: "https://noc.example.org",
  homeUrl: "https://www.example.org",
  scheduleUrl: "https://www.example.org/schedule",
  firewallName: "patchbay-core",
  dayLabels: { "2030-05-18": "Day 1", "2030-05-19": "Day 2" },

  insideNetworks: ["10.20.", "10.30."],
  wanInterface: "wan1",
  wiredInterface: "wired",
  networks: ["patchbay"],
  hotAccessPoint: 20,

  privacy: {
    maskDevices: true,
    publishLogs: true,
    tracker: true,
    socialPanel: false,
    adminEvents: false,
  },

  floors: [
    {
      id: "1",
      label: "1st floor",
      rooms: [
        { x: 60, y: 60, w: 520, h: 300, label: "Main Hall" },
        { x: 640, y: 60, w: 300, h: 220, label: "Workshop Room" },
        { x: 60, y: 420, w: 520, h: 160, label: "Lobby" },
        { x: 640, y: 340, w: 300, h: 240, label: "Kitchen", context: true },
        { x: 460, y: 640, w: 120, h: 100, label: "Stairs", context: true },
      ],
    },
    {
      id: "2",
      label: "2nd floor",
      rooms: [
        { x: 60, y: 60, w: 400, h: 280, label: "Library" },
        { x: 520, y: 60, w: 420, h: 280, label: "Hack Lounge" },
        { x: 60, y: 420, w: 880, h: 140, label: "Hallway" },
        { x: 460, y: 640, w: 120, h: 100, label: "Stairs", context: true },
      ],
    },
  ],

  accessPoints: {
    FP000SAMPLE00001: { name: "Main Hall Left", room: "Main Hall", floor: "1", x: 180, y: 210, talkRoom: "main" },
    FP000SAMPLE00002: { name: "Main Hall Right", room: "Main Hall", floor: "1", x: 460, y: 210, talkRoom: "main" },
    FP000SAMPLE00003: { name: "Workshop", room: "Workshop Room", floor: "1", x: 790, y: 170, talkRoom: "workshop" },
    FP000SAMPLE00004: { name: "Lobby", room: "Lobby", floor: "1", x: 320, y: 500 },
    FP000SAMPLE00005: { name: "Library", room: "Library", floor: "2", x: 260, y: 200, talkRoom: "library" },
    FP000SAMPLE00006: { name: "Hack Lounge East", room: "Hack Lounge", floor: "2", x: 830, y: 200, talkRoom: "lounge" },
    FP000SAMPLE00007: { name: "Hack Lounge West", room: "Hack Lounge", floor: "2", x: 620, y: 200, talkRoom: "lounge" },
    FP000SAMPLE00008: { name: "Upstairs Hallway", room: "Hallway", floor: "2", x: 500, y: 490 },
  },
  talkRooms: [
    { match: "Main Hall", key: "main" },
    { match: "Workshop Room", key: "workshop" },
    { match: "Library", key: "library" },
    { match: "Hack Lounge", key: "lounge" },
    { match: "Lockpick Table", key: "lounge" },
  ],
  sharedTalkRooms: ["lounge"],
  talkNotes: {
    villages: "The Hack Lounge and the Lockpick Table share two access points, so they get one number between them.",
  },

  uplinkMbps: 1000,

  topology: `
        internet
            |
      1 Gbps uplink
            |
   +-----------------+
   |  patchbay-core  |  firewall, DHCP, DNS filter, wireless controller
   +-----------------+
            |
     +------+------+
     |             |
  switch 1      switch 2
     |             |
  4 radios      4 radios
 (1st floor)   (2nd floor)`,
  build: [
    ["Firewall", "one, and every packet of the conference goes through it"],
    ["Switches", "two, linked by fiber between the floors"],
    ["Wireless", "eight access points, 2.4, 5 and 6 GHz, one network name"],
    ["Uplink", "1 Gbps up and down"],
    ["Logs", "every event goes to the box that serves this page"],
  ],
  numbers: [
    { value: "8", label: "access points" },
    { value: "2", label: "floors" },
    { value: "1 Gbps", label: "uplink" },
    { value: "0", label: "real attendees" },
  ],
  faq: [
    ["Is this a real conference?", "No. Patch Bay ships with noc-kit so there is something to look at. The people, the hotel and the logs are made up."],
    ["What does the network log?", "Which access point a device used, which names it looked up, and how much it moved. Not what was in the traffic."],
    ["Can someone find me in the logs?", "Device names and hardware addresses are swapped for made-up ones before a line is stored. A person who knows where you sat at a given minute could still pick out that trail."],
  ],
  sponsors: [],
  thanks: ["the volunteers who ran the cable, all of them imaginary"],
  footer: "Encrypt your traffic. Treat every network as hostile, including ours.",
  pcaps: [],
};
