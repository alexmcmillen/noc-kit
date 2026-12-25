/**
 * Everything that belongs to one conference. A new year edits the files in
 * event/ and nothing else; the rest of the repo reads these settings.
 */

export type AccessPoint = {
  /** Current display name. Logs may carry older names, so nothing joins on it. */
  name: string;
  /** Shorter name for the map, where markers sit close together. */
  label?: string;
  /** Room shown on the tracker. "NOC" is never named as the room a device spent most time in. */
  room: string;
  /** Id of a floor in `floors`. */
  floor: string;
  /** Marker position on that floor's 1000 x 800 map. */
  x: number;
  y: number;
  /** Room key used to count talks. Leave out for hallways and the NOC. */
  talkRoom?: string;
};

export type FloorRoom = {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  /** Drawn faintly: shown for orientation, has no access point. */
  context?: boolean;
};

export type Floor = { id: string; label: string; rooms: FloorRoom[] };

export type Sponsor = { name: string; href: string; role: string; logo?: string; logoHeight?: number };

export type CopyKey =
  /** On the banner once it is over, under the final numbers. */
  | "wrap"
  /** Next to the scavenger hunt link on the front page. */
  | "hunt"
  /** Above the firewall panel. */
  | "telemetry"
  /** Under the list of the biggest talkers. */
  | "talkers"
  /** Under the beacon table, a worked example. */
  | "beacons"
  /** End of the note on how rooms were counted. */
  | "rooms"
  /** After the count of other people's access points. */
  | "airspace"
  /** The name used in "Meanwhile ... has logged exactly N IPv6 sessions". */
  | "ipv6"
  /** Front page and tracker page: what the tracker is. */
  | "tracker"
  /** Tracker page: extra points under "Read this first". */
  | "trackerNote"
  /** Dataset page: what the captures are. */
  | "pcaps"
  /** Dataset page: last line. */
  | "dataset";

export type EventConfig = {
  /** Short name, used in titles: "Sample Con 1". */
  name: string;
  /** Full name, used once near the top. */
  longName: string;
  venue: string;
  /** One line under the date: "the third Patch Bay". */
  tagline?: string;
  /** Large text drawing at the top of the front page. */
  banner: string;
  /** ISO times with their offset. Doors open, and the last session ends. */
  startsAt: string;
  endsAt: string;
  /** IANA name, for example "America/New_York". Clock changes are handled. */
  timeZone: string;
  /** Address of this site, without a slash at the end. */
  siteUrl: string;
  /** The conference's own site. */
  homeUrl: string;
  scheduleUrl?: string;
  /** Hostname of the firewall, as it appears in devname=. */
  firewallName: string;
  /** Labels for the daybook, keyed on UTC date. */
  dayLabels: Record<string, string>;

  /** Prefixes of the client networks. Only these resolve in the tracker. */
  insideNetworks: string[];
  /** Firewall interface that faces the internet, as in srcintf=. */
  wanInterface: string;
  /** Wired client interface, if there is one, as in srcintf=. */
  wiredInterface?: string;
  /** Your own network names. Masking replaces every other one, because phones are often named after people. */
  networks?: string[];
  /** How many access points you put up. Left out: as many as `accessPoints` lists. */
  accessPointsDeployed?: number;
  /** More than this many devices in 15 minutes marks an access point as hot. */
  hotAccessPoint: number;

  privacy: {
    /**
     * true: the collector replaces device names and hardware addresses with
     * made-up ones before anything is stored. See docs/privacy.md.
     */
    maskDevices: boolean;
    /** true: publish the daily log files for download. */
    publishLogs: boolean;
    /** true: serve the device tracker at /track. */
    tracker: boolean;
    /** true: count and publish the dating and adult site totals. */
    socialPanel: boolean;
    /**
     * true: also store and publish the firewall's own events, which say who
     * logs in to it, from where, and what they change. Leave it off while the
     * firewall is in use.
     */
    adminEvents: boolean;
  };

  floors: Floor[];
  /** Keyed on serial number, the only name that never changes. */
  accessPoints: Record<string, AccessPoint>;
  /**
   * Maps a room name in the schedule to a talkRoom key. Rooms behind the same
   * access points share a key.
   */
  talkRooms: Array<{ match: string; key: string }>;
  /** talkRoom keys that stand for more than one schedule room. */
  sharedTalkRooms: string[];
  /** Notes above the lists of talks, workshops and villages. */
  talkNotes: { talks?: string; workshops?: string; villages?: string };

  /** Speed of the internet link, for the gauge. */
  uplinkMbps: number;

  topology: string;
  build: Array<[string, string]>;
  numbers: Array<{ value: string; label: string }>;
  faq: Array<[string, string]>;
  sponsors: Sponsor[];
  thanks: string[];
  footer: string;
  /** Your own words in place of a few standard paragraphs. */
  copy?: Partial<Record<CopyKey, string>>;
  /** Packet captures in event/pcaps, offered for download. */
  pcaps: Array<{ name: string; bytes: number; blurb: string }>;
};
