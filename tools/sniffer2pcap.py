"""Convert FortiOS `diagnose sniffer packet ... 6 <n> a` console text into a pcap.

Verbosity 6 prints the full ethernet frame as hex offset lines under a header
line carrying an absolute UTC timestamp. Assemble both into DLT_EN10MB records.
"""
import re
import struct
import sys
from datetime import datetime, timezone

HDR = re.compile(r"^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}\.\d+) (.+?) -- ")
HEX = re.compile(r"^0x([0-9a-f]{4})\s+((?:[0-9a-f]{2,4}\s+)+?)\s{2,}")


def parse(path):
    packets = []
    ts = None
    buf = bytearray()
    for line in open(path, errors="replace"):
        line = line.rstrip("\n")
        m = HDR.match(line)
        if m:
            if ts is not None and buf:
                packets.append((ts, bytes(buf)))
            date, clock, _iface = m.group(1), m.group(2), m.group(3)
            dt = datetime.strptime(f"{date} {clock}", "%Y-%m-%d %H:%M:%S.%f")
            ts = dt.replace(tzinfo=timezone.utc).timestamp()
            buf = bytearray()
            continue
        h = HEX.match(line)
        if h and ts is not None:
            off = int(h.group(1), 16)
            data = bytes.fromhex(h.group(2).replace(" ", ""))
            if off != len(buf):
                buf.extend(b"\x00" * max(0, off - len(buf)))
                del buf[off:]
            buf.extend(data)
    if ts is not None and buf:
        packets.append((ts, bytes(buf)))
    return packets


def write_pcap(packets, out):
    with open(out, "wb") as f:
        f.write(struct.pack("<IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 262144, 1))
        for ts, data in packets:
            sec = int(ts)
            usec = int(round((ts - sec) * 1_000_000))
            if usec >= 1_000_000:
                sec += 1
                usec -= 1_000_000
            f.write(struct.pack("<IIII", sec, usec, len(data), len(data)))
            f.write(data)


if __name__ == "__main__":
    src, dst = sys.argv[1], sys.argv[2]
    pkts = parse(src)
    write_pcap(pkts, dst)
    total = sum(len(p) for _, p in pkts)
    print(f"{dst}: {len(pkts)} packets, {total} bytes")
