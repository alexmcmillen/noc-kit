import { describe, expect, test } from "bun:test";
import { maskLine, maskMac, maskName } from "../collector/mask";
import { isRandomizedMac } from "../lib/fortios";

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
  test("a neighbour's access point and the rest of the line stay as they were", () => {
    const line = `subtype="wireless" action="rogue-ap-detected" bssid="00:00:5e:00:53:01" stamac="N/A" ssid="Hotel"`;
    expect(maskLine(line, KEY)).toBe(line);
    expect(maskLine(DHCP, KEY)).toContain("ip=10.20.0.7 lease=604800");
  });
});
