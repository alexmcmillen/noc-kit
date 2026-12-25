import { describe, expect, test } from "bun:test";
import { maskLine, maskMac, maskName } from "../collector/mask";
import { isAdminEvent, isRandomizedMac } from "../lib/fortios";

const KEY = "test key that is long enough to use";
const DHCP = `<133>date=2030-05-18 time=13:02:03 logdesc="DHCP Ack log" dhcp_msg="Ack" mac="A6:11:22:33:44:55" ip=10.20.0.7 lease=604800 hostname="Adas-Laptop" msg="DHCP server sends a DHCPACK to Adas-Laptop"`;
const WIFI = `<133>date=2030-05-18 time=13:02:09 type="event" subtype="wireless" sn="FP000SAMPLE00001" stamac="a6:11:22:33:44:55" msg="Client a6:11:22:33:44:55 authenticated"`;

describe("masking", () => {
  test("no name or address is left anywhere in the line", () => {
    for (const line of [DHCP, WIFI]) {
      const out = maskLine(line, KEY);
      expect(out.toLowerCase()).not.toContain("a6:11:22:33:44:55");
      expect(out).not.toContain("Adas");
    }
  });
  test("the same device gets the same address in every kind of line", () => {
    const a = /mac="([^"]+)"/.exec(maskLine(DHCP, KEY))![1];
    const b = /stamac="([^"]+)"/.exec(maskLine(WIFI, KEY))![1];
    expect(a).toBe(b);
  });
  test("another key gives another address", () => {
    expect(maskMac("a6:11:22:33:44:55", KEY)).not.toBe(maskMac("a6:11:22:33:44:55", `${KEY}2`));
  });
  test("whether an address was randomized survives", () => {
    for (const mac of ["a6:11:22:33:44:55", "00:11:22:33:44:55", "3c:22:fb:00:00:01", "02:00:00:00:00:01"])
      expect(isRandomizedMac(maskMac(mac, KEY))).toBe(isRandomizedMac(mac));
  });
  test("names a device ships with stay", () => {
    expect(maskName("iPhone", KEY)).toBe("iPhone");
    expect(maskName("Adas-Laptop", KEY)).toMatch(/^[a-z]+-[a-z]+-\d{1,3}$/);
  });
  test("nothing after a shipped name slips through", () => {
    for (const n of ["Smith-Family-Laptop", "LAPTOP-ALICESMITH", "pc-jdoe", "win-bobjones", "Galaxy S24 Alice Smith", "android alice smith", "roku smith family", "DESKTOP-4F7G2K1", "ESP_A1B2C3", "smitty"])
      expect(maskName(n, KEY)).toMatch(/^[a-z]+-[a-z]+-\d{1,3}$/);
    for (const n of ["Pixel-9", "Pixel-8-Pro", "Galaxy-S24-Ultra", "MacBookPro", "N/A", ""]) expect(maskName(n, KEY)).toBe(n);
  });
  test("hardware addresses go in every spelling, and stay one device", () => {
    const want = maskMac("a6:11:22:33:44:55", KEY).replaceAll(":", "");
    const out = maskLine(`macaddr="A6-11-22-33-44-55" new_mac=a611.2233.4455 srcmac=a61122334455 srcip=fe80::a411:22ff:fe33:4455 dstip=2001:db8:aa:bb:cc:dd:ee:ff`, KEY);
    expect(out.toLowerCase()).not.toMatch(/11-?22-?33|2233|a411:22ff/);
    expect(/macaddr="([^"]+)"/.exec(out)![1].replaceAll("-", "").toLowerCase()).toBe(want);
    expect(/new_mac=(\S+)/.exec(out)![1].replaceAll(".", "")).toBe(want);
    expect(/srcmac=(\S+)/.exec(out)![1]).toBe(want);
    expect(out).toContain("dstip=2001:db8:aa:bb:cc:dd:ee:ff");
  });
  test("people's logins, addresses and secrets in web addresses", () => {
    const out = maskLine(`type="utm" user="alice.smith" unauthuser="bob@corp.example.com" hostname="www.example.org" url="http://bob:hunter2@www.example.org/a?token=s3cretvalue" msg="mail from carol@example.net"`, KEY);
    expect(out).not.toMatch(/alice|bob|carol|hunter2|s3cret/);
    expect(out).toContain('hostname="www.example.org"');
    expect(out).toContain("www.example.org/a?...");
  });
  test("other people's networks, but not our own", () => {
    const line = (ssid: string) => `subtype="wireless" action="rogue-ap-detected" bssid="02:00:00:00:00:09" stamac="N/A" ssid="${ssid}" security="WPA2"`;
    const out = maskLine(line("Alice Smith's iPhone"), KEY, ["patchbay"]);
    expect(out).not.toMatch(/Alice|02:00:00:00:00:09/);
    expect(out).toContain('stamac="N/A"');
    expect(maskLine(line("patchbay"), KEY, ["patchbay"])).toContain('ssid="patchbay"');
  });
  test("lookups that only make sense inside the building", () => {
    const q = (n: string) => /qname="([^"]*)"/.exec(maskLine(`qname="${n}" qtype="A"`, KEY))![1];
    expect(q("alices-mbp.lan")).toMatch(/^[a-z]+-[a-z]+-\d+\.lan$/);
    expect(q("Alices MBP._companion-link._tcp.local")).not.toContain("Alice");
    for (const n of ["www.example.org", "wpad", "_dns-sd._udp.local", "7.0.20.10.in-addr.arpa"]) expect(q(n)).toBe(n);
  });
  test("an awkward name can't break the rest of the line", () => {
    for (const name of ["1", "a", "notice", "macs", "05", "$&"]) {
      const out = maskLine(DHCP.replaceAll("Adas-Laptop", name), KEY);
      expect(out).toStartWith("<133>date=2030-05-18 time=13:02:03 ");
      expect(out).toContain("ip=10.20.0.7 lease=604800");
      expect(out).not.toContain(`hostname="${name}"`);
      expect(/mac="([^"]+)"/.exec(out)![1].toLowerCase()).toBe(maskMac("a6:11:22:33:44:55", KEY));
    }
    const quoted = maskLine(`dhcp_msg="Ack" hostname="Al\\"Alice-Smith" lease=1 msg="x"`, KEY);
    expect(quoted).not.toContain("Alice");
    expect(quoted).toContain("lease=1");
  });
  test("a very long line is done quickly", () => {
    const t = performance.now();
    for (const junk of ['a="', "a=", "0a:", "x@", "?", "//"]) maskLine(`msg="${junk.repeat(8192 / junk.length)}`, KEY);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

test("the firewall's own events are told apart", () => {
  const ev = (rest: string) => `<133>date=2030-05-18 logid="0100032001" type="event" ${rest}`;
  expect(isAdminEvent(ev(`subtype="system" logdesc="Admin login failed" user="root"`))).toBe(true);
  expect(isAdminEvent(ev(`subtype="system" logdesc="Admin login failed" user="x dhcp_msg=" status="failed"`))).toBe(true);
  expect(isAdminEvent(ev(`subtype="vpn" user="ada"`))).toBe(true);
  expect(isAdminEvent(ev(`subtype="system" action="perf-stats" cpu=1`))).toBe(false);
  expect(isAdminEvent(DHCP.replace("logdesc", 'type="event" subtype="system" logdesc'))).toBe(false);
  expect(isAdminEvent(ev(`subtype="wireless" action="x"`))).toBe(false);
  expect(isAdminEvent(`<133>type="traffic" subtype="forward"`)).toBe(false);
});
