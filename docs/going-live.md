# Going live

One small box on the NOC network runs three things: the collector, the site, and
a reverse proxy in front of the site.

## 1. The box

A small Linux machine with 4 cores, 8 GB of memory and 100 GB of disk is enough
for a few thousand attendees. Expect about 1 GB of logs a day per 1,000 devices.

```sh
git clone <your private copy> noc && cd noc
bun install
cp .env.example .env     # then fill it in; `openssl rand -hex 32` makes a key
bun run build
```

Bun reads `.env` by itself. Keep that file off GitHub.

## 2. Keep it running

`/etc/systemd/system/noc-collector.service`:

```ini
[Unit]
After=network-online.target

[Service]
WorkingDirectory=/home/noc/noc
ExecStart=/usr/local/bin/bun run collect
Restart=always
User=noc

[Install]
WantedBy=multi-user.target
```

Make a second one, `noc-site.service`, with `bun run start`. Then
`systemctl enable --now noc-collector noc-site`.

## 3. The firewall

The logs have to be in UTC, because the analyzer reads them that way:

```
config system global
    set timezone "Etc/UTC"
end
config log syslogd setting
    set status enable
    set server "<address of the box>"
    set mode reliable
    set port 5140
    set format default
end
config log syslogd filter
    set severity information
end
```

`reliable` means syslog over TCP, which is what the collector speaks. Plain
syslog is not encrypted, so keep the box on the same trusted network as the
firewall, set `SYSLOG_SENDERS` to the firewall's address, and never open that
port to the internet.

Check that lines arrive: `tail -f data/logs/fortios-$(date -u +%F).log`

## 4. The site

`bun run start` listens on 127.0.0.1. Put a reverse proxy with HTTPS in front
(Caddy: `reverse_proxy 127.0.0.1:3000`), and set `TRUST_PROXY=1`, so the limits
count visitors and not the proxy.

## 5. While it runs

- The dashboard is rebuilt every two minutes, room counts and trails every ten.
- Add findings to `event/findings.json` as you see them. They show up at once.
- New scavenger hunt questions go into `event/challenges.ts` as a new wave.
  `bun run challenge "the answer"` makes the hash. Then
  `bun run build && systemctl restart noc-site`.
- Copy `data/` somewhere else every night. It is the only copy.
