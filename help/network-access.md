---
url: /settings?group=data-maintenance
---

# Reaching Quilltap from Another Machine

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

By default, Quilltap can be opened only from the computer it runs on. This page explains how to let a phone, tablet or another computer on your network reach it, and what to do first to keep it safe. Network access is controlled from the command line, the desktop app's start screen or environment variables. There is no settings card for it.

## Why the default is local only

Quilltap has no login. Anyone who can reach its address can read every chat, change any character, open a terminal and install plugins. So Quilltap listens only on your own machine unless you tell it otherwise.

- **Command line or desktop app:** Quilltap listens on `127.0.0.1` (this computer only). Other devices on your network cannot connect.
- **Docker:** inside the container it listens on every address, so the port you publish with `-p` decides who can reach it. `-p 127.0.0.1:3000:3000` keeps it to the host computer. `-p 3000:3000` opens it to your whole network.

## Let other devices connect

Only do this on a network you trust, such as your home network.

**Command line.** Start Quilltap with:

```
quilltap --host 0.0.0.0
```

or set `QUILLTAP_HOST=0.0.0.0` in the environment before starting it. Add `--port` and a number to change the port from the default, 3000.

To listen on only one of your computer's network addresses, give that address, for example `quilltap --host 192.168.1.20`. Quilltap then does not answer at `localhost`, even on the same computer: open the address the command prints, such as `http://192.168.1.20:3000`. Other `quilltap` commands find the server at that address on their own.

When Quilltap listens on anything other than this computer, it writes a warning to its log at startup, because everyone who can reach that address can use the whole instance.

`QUILLTAP_HOST` is the setting that chooses the address. Quilltap also reads `HOSTNAME`, but only when it holds an IP address (such as `0.0.0.0` or `192.168.1.20`) or `localhost`. Many systems set `HOSTNAME` to the computer's name; Quilltap ignores that, stays on `127.0.0.1`, and writes a note to its log saying to use `QUILLTAP_HOST`.

**Desktop app** (version 4.2.6 or later of the Quilltap desktop shell). Tick **Open to the network** at the bottom of the start screen, then press **Start**. It is unticked by default, which keeps Quilltap local.

**Docker.** Publish the port without the `127.0.0.1:` prefix.

Then, on the other device, go to `http://` followed by your computer's IP address and the port, for example `http://192.168.1.20:3000`. Once Quilltap listens on your network in one of these ways, it accepts a visit by IP address with no further setup.

## Use a name instead of an IP address

Quilltap refuses requests addressed to a host name it does not know. This protects you from a malicious web page that tricks your browser into talking to your Quilltap. These addresses are accepted without any setup:

- `localhost` and names ending in `.localhost`
- This computer's own local addresses, `127.0.0.1` and `[::1]`
- Any other IP address, but only when Quilltap listens on your network (`--host 0.0.0.0`, **Open to the network**, or Docker)

When Quilltap listens only on this computer, which is the default outside Docker, it refuses any other IP address unless you list it. You will usually meet this only if another program on the same computer, such as a reverse proxy, passes visits on to Quilltap. It also applies to `http://0.0.0.0:3000`: open `http://localhost:3000` instead.

To use any other name, such as `nas.local` or a domain served by a reverse proxy, list it in the `QUILLTAP_ALLOWED_HOSTS` environment variable, separated by commas. The list can hold IP addresses too; write an IPv6 address in square brackets:

```
QUILLTAP_ALLOWED_HOSTS=nas.local,quill.example.com,192.168.1.20
```

`*.example.com` accepts every subdomain. The host name or IP address in `BASE_URL`, if you set it, is accepted automatically. For requests from a browser page, `BASE_URL` must match the page's address exactly, including `http` or `https` and the port. A name or address in `QUILLTAP_ALLOWED_HOSTS` is accepted on any port. Restart Quilltap after changing environment variables.

## Requests from other web sites

Quilltap refuses requests to its API that your browser says came from a different web site, and it never grants cross-site permission. Quilltap's own pages are not affected. This also means another web application cannot connect to your Quilltap from a browser.

## Do not expose Quilltap to the internet directly

Never forward a port from your router straight to Quilltap, and do not publish it on a public server by itself. Without a login, the whole internet could use it.

If you need access from outside your home:

- Put it behind a VPN you control, or
- Put it behind a reverse proxy or single-sign-on gate that asks for credentials, and set `BASE_URL` to the public address. If the proxy runs on the same computer as Quilltap and you open it by a bare IP address, such as `http://192.168.1.20`, Quilltap refuses the visit when the proxy passes that address on. Set `BASE_URL` to it, or add the IP address to `QUILLTAP_ALLOWED_HOSTS`.

HTTPS keeps the conversation private on the way, but it does not check who is connecting.

## Common questions

**Quilltap says "port 3000 on 127.0.0.1 is already in use" and stops.** Two programs cannot listen on the same port. Quilltap may already be running: open `http://localhost:3000` to see. If something else uses the port, stop it, or start Quilltap on another port, for example `quilltap start --port 3005`. To run two instances at once, give each its own port. Quilltap checks the port before it opens your data, so nothing is lost.

**Another device gets "Forbidden" or a blank error.**
The address it used is probably one Quilltap does not know. The message names it: "host not allowed", then the name or IP address. Add that to `QUILLTAP_ALLOWED_HOSTS` and restart. If it is a name and Quilltap listens on your network, you can use the computer's IP address instead. If it is an IP address, Quilltap is listening only on this computer and a reverse proxy or other program is passing visits on to it.

**The other device cannot connect at all.**
Check that Quilltap was started with `--host 0.0.0.0` (or **Open to the network** ticked), that both devices are on the same network, and that your firewall allows the port. In Docker, check the `-p` mapping.

**I opened it to the network by mistake.**
Stop Quilltap and start it again without `--host`, or with the box unticked.

**I set `HOSTNAME` and Quilltap still listens only on this computer.**
`HOSTNAME` counts only when it is an IP address or `localhost`. Set `QUILLTAP_HOST` instead, for example `QUILLTAP_HOST=0.0.0.0`.

**Does Quilltap work as an app on my phone?**
You can open it in the phone's browser using the address above. Quilltap's interface adapts to small screens.

## In-Chat Navigation

Network settings live in the environment and on the command line rather than in a settings card. The nearest related screen is the Data & Maintenance group:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Data Directory](data-directory.md) — where Quilltap keeps your data
- [Database Protection](database-protection.md) — the encryption key and passphrase
