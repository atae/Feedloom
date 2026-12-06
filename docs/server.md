# Running Feedloom as a server (phone app)

The same core that runs inside the desktop app can run on a home server, so a phone can use Feedloom as an
installable web app, with your looks and with articles saved for offline reading.

## 1. Install on the server

Needs Node 22.5 or newer (for the built-in SQLite).

```sh
git clone https://github.com/atae/Feedloom.git ~/feedloom
cd ~/feedloom
npm install --omit=dev          # skips Electron; the server doesn't need it
node bin/feedloom-server.js set-password
```

Data goes to `~/.local/share/feedloom-server/` (`data/` for the database, sessions and password, `config/` for
looks, keys and rules). Change them with `--data DIR` / `--config DIR`.

## 2. Run it as a service

`~/.config/systemd/user/feedloom.service`:

```ini
[Unit]
Description=Feedloom server
After=network-online.target

[Service]
WorkingDirectory=%h/feedloom
ExecStart=/usr/bin/node bin/feedloom-server.js --port 8787
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now feedloom
loginctl enable-linger "$USER"   # keep it running when you're logged out
```

It listens on `127.0.0.1:8787` only. Nothing outside the machine can reach it until you add the next step.

## 3. HTTPS over Tailscale

Home-screen apps and service workers need HTTPS. Tailscale gives the machine a certificate for its tailnet name:

```sh
tailscale serve --bg 8787
tailscale serve status            # shows https://<machine>.<tailnet>.ts.net
```

Only devices on your tailnet can open that address. To also refuse other host names, start the server with
`--allow-host <machine>.<tailnet>.ts.net`.

## 4. Install on the iPhone

1. With Tailscale connected, open `https://<machine>.<tailnet>.ts.net` in **Safari**.
2. Share → **Add to Home Screen**.
3. Open Feedloom from the Home Screen and sign in there. (A Home Screen app keeps its own sign-in, separate
   from Safari's, and iOS keeps its saved data only for installed apps.)

You stay signed in. Settings → *On this device* chooses how many unread articles to keep offline and whether
to keep their images; starred articles are always kept. Read and star changes made offline are sent when the
server is reachable again. Settings → *Sign out of this device* ends that session; `set-password` signs out
every device.

On a phone Feedloom shows one pane at a time: tap a feed for its articles, an article to read it, `‹` to go back.
Swipe right in an article to go back and left for the next one; swipe a list row left to mark it read and right
to star it; pull the list down to refresh.

## Keeping desktop and phone in step

- **Feeds and read state:** turn on FreshRSS sync in both the desktop app and the server (Settings → Sync).
- **Looks:** either export/import them, or point the server's `--config` at a Syncthing-synced copy of the
  desktop config folder (`~/.config/Feedloom/config`) so every look you make on the desktop shows up on the phone.
  Looks can list effects to skip on phones in `look.json` → `"phone": { "disableMods": [...] }`.
- **The designer on the phone** uses whatever AI provider the server has: Claude Code needs `claude` installed
  and signed in on the server; an API key or a local OpenAI-compatible endpoint (e.g. vLLM) works too.
  Screenshots for the designer are only available in the desktop app.
