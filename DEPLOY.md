# Deploying MarketViewer for free — Oracle Cloud + Cloudflare Tunnel

Run MarketViewer on a public URL with **$0 recurring cost** and no open
inbound ports on the server. The whole app is one dependency-free Node file
(`server.mjs`), so deployment is: a tiny free VM, `node server.mjs`, and a
Cloudflare Tunnel in front of it.

```
 your browser ──HTTPS──▶ Cloudflare edge ──outbound tunnel──▶ Oracle free VM
   (any device)            (no open ports)   cloudflared      node server.mjs
                                                               └─▶ NSE charting / NSE EOD / Dhan / Yahoo
```

## Cost

| Item | Cost |
|---|---|
| Oracle Cloud **Always Free** VM (1 OCPU / 1 GB) | $0 — credit card is required only to verify identity |
| Cloudflare account + Tunnel | $0 |
| Custom domain (optional) | ~$8–12/year (only if you want a fixed pretty URL) |
| Dhan real-time data (optional) | $0 — free demat account + free API token |
| This repo (MIT) | $0 |

**True total: $0** if you accept a random tunnel URL, ~$10/year if you want a
stable domain. The "hidden cost" traps to avoid are listed at the bottom —
they all come from picking *paid* cloud resources, which this guide never does.

## Fastest path: your own PC (no card, no signup, $0 forever)

**Every cloud provider (Oracle included) requires a credit/debit card at
signup — there is no way around it.** If you have no card, or you just want
the site live in two minutes, host it on your own computer with a Cloudflare
**quick tunnel**: no Oracle, no Cloudflare account, no signup, nothing to
bill, ever.

```powershell
# 1. start the app (as always)
node server.mjs

# 2. download cloudflared — anonymous free tool, no account needed (Windows x64)
mkdir $env:USERPROFILE\.cloudflared -Force
curl -L -o $env:USERPROFILE\.cloudflared\cloudflared.exe `
  https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe

# 3. open a public HTTPS URL (prints https://xxxx.trycloudflare.com)
& $env:USERPROFILE\.cloudflared\cloudflared.exe tunnel --url http://localhost:5173
```

Open the printed URL from any phone/laptop — full MarketViewer over HTTPS.
On macOS/Linux the binary is `cloudflared-linux-amd64` /
`cloudflared-macos-amd64` from the same releases page.

**Make it survive reboots (Windows, no admin needed):** Task Scheduler
logon tasks require elevation, so use the Startup folder instead — two tiny
launchers already set up on this machine:

| File | Purpose |
|---|---|
| `C:\Users\Admin\.cloudflared\mv-server.ps1` | starts `node server.mjs` hidden (absolute node path, duplicate guard, startup/response log) |
| `C:\Users\Admin\.cloudflared\mv-server.log` / `mv-server-err.log` | launcher status and server stdout/stderr (check these if the page does not load) |
| `C:\Users\Admin\.cloudflared\mv-tunnel.ps1` | starts the quick tunnel hidden, clears the old log first |
| `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MarketViewer-Server.vbs` | runs the server launcher hidden at logon (`WScript.Shell.Run ..., 0, False` — no window, no flash) |
| `…\Startup\MarketViewer-Tunnel.vbs` | runs the tunnel launcher at logon |

**Rules of this path:**

- Your PC must be **on and logged in** for the site to be reachable (Startup folder runs at logon; an "At startup" Task Scheduler task that runs before login requires administrator privileges).
- The launcher checks `http://127.0.0.1:5173/api/provider` first, so logging in again or running it twice never spawns a duplicate server. Node is launched with `-WindowStyle Hidden` and output redirected to `.cloudflared\mv-server-out.log` / `mv-server-err.log`; nothing visible appears on screen or in the taskbar.
- To stop it: `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where CommandLine -match 'server\.mjs' | Stop-Process -Force`. To start it again immediately without rebooting: double-click `MarketViewer-Server.vbs` in the Startup folder (or `wscript.exe "<path>"`).
- Quick-tunnel URLs are random and **change on every restart** — the current
  URL is always the last `https://….trycloudflare.com` line in
  `C:\Users\Admin\.cloudflared\tunnel.log`.
- $0 forever: no trial, no expiry, no card, no account — there is nothing to
  bill. The only cost is your PC's electricity.

## Oracle Cloud + Cloudflare Tunnel (24/7 without your PC)

Use this when you want the site up even while your computer is off. Remember:
Oracle signup **requires a card** (identity verification, never charged if
you stay on Always Free shapes; after the 30-day trial do the one-click
"Upgrade to Pay As You Go" so your Always Free VM isn't deleted — still
$0/month within free limits).

## What you need

- An Oracle Cloud account (free, needs a credit/debit card for verification)
- A Cloudflare account (free, no card)
- A GitHub account (to clone this repo) — or skip git and upload the files
- ~30 minutes, and basic comfort with a Linux terminal

---

## Step 1 — Create the free VM on Oracle Cloud

1. Sign up at <https://cloud.oracle.com/free> (Always Free tier). Notes:
   - Oracle verifies with a card but does **not** charge anything if you only
     create Always Free resources.
   - New accounts in some regions get **"Out of capacity"** when creating a
     VM. Pick another region (Mumbai `ap-mumbai-1` or Hyderabad
     `ap-hyderabad-1` are closest to NSE and usually work) and retry — the
     error is about capacity, not your account.
2. Menu → **Compute → Instances → Create instance**:
   - **Name:** `marketviewer`
   - **Image:** Ubuntu 22.04 or 24.04 (or any Linux)
   - **Shape:** `VM.Standard.E2.1.Micro` (AMD, 1 OCPU / 1 GB RAM — Always
     Free). The app's heavy work (scans, charts, AI chat) runs in the
     *browser*, so 1 GB on the server is plenty. Do **not** pick VM.Standard
     (non-micro), GPU, or bare-metal shapes — those bill.
   - **SSH key:** paste your public key (`cat ~/.ssh/id_ed25519.pub` on
     Windows/Mac; generate with `ssh-keygen` if missing).
3. Under **Networking → Add network security rules**, keep the default
   ingress that allows SSH (TCP 22). Nothing else needs to be open — the
   tunnel is an *outbound* connection, so no HTTP port is ever exposed.
4. Launch, wait for the state **Running**, and note the **public IP**.

---

## Step 2 — Install Node on the VM

SSH in:

```bash
ssh ubuntu@<YOUR_PUBLIC_IP>
```

Install Node 20 (server.mjs uses only Node built-ins — there is **no
`npm install`**, no `node_modules`, nothing else to set up):

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git
node -v    # v20.x
```

### Optional: official NSE/AMFI data (Python + jugaad-data)

The app works without Python (NSE charting + Yahoo), but for official NSE daily
bars, full index history and AMFI mutual-fund NAVs install the one Python
dependency (no API key):

```bash
sudo apt-get install -y python3 python3-pip   # Windows: python.org installer
pip3 install --user jugaad-data               # or: pip install jugaad-data
```

On Windows just make sure `python` (or the `py` launcher) is on PATH.
`GET /api/provider` reports `python`/`jugaad: true` when the helper is live.

---

## Step 3 — Put the app on the VM

```bash
sudo mkdir -p /opt/marketviewer
sudo chown -R "$USER" /opt/marketviewer
cd /opt/marketviewer
git clone https://github.com/CODEboi010/MarketViewer.git .
```

If the repo is private, clone with a GitHub personal access token
(`git clone https://<TOKEN>@github.com/CODEboi010/MarketViewer.git .`), or
simply upload the folder from your PC:

```powershell
scp -r C:\Users\Admin\Desktop\MarketViewer\* ubuntu@<YOUR_PUBLIC_IP>:/opt/marketviewer/
```

### Optional: real-time data (Dhan)

On the VM:

```bash
cd /opt/marketviewer
cp .env.example .env
nano .env        # paste DHAN_CLIENT_ID / DHAN_ACCESS_TOKEN, save (Ctrl+O, Ctrl+X)
chmod 600 .env   # never commit or share this file
```

Without `.env` everything still works — quotes fall back to Yahoo's ~15-min
delayed feed.

### Quick test before going public

```bash
node server.mjs &
curl -s localhost:5173/api/provider   # should list active providers
curl -s "localhost:5173/api/candles?symbol=RELIANCE&tf=1d" | head -c 200
kill %1
```

---

## Step 4 — Cloudflare Tunnel

The tunnel makes the VM reachable on an HTTPS URL **without opening any
inbound port** and without exposing the VM's IP.

### Install cloudflared

```bash
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared
```

### Option A — zero cost, no domain, random URL (recommended to start)

```bash
cloudflared tunnel --url http://localhost:5173
```

It prints a URL like `https://random-words-here.trycloudflare.com` — open it
and MarketViewer is live. This URL **changes every time the tunnel
restarts**, which is fine for personal use (and doubles as a secret: nobody
can find your instance). Skip to Step 5 to make both services start at boot.

### Option B — stable URL (needs a domain, ~$10/year)

1. Add your domain to Cloudflare (free plan). Buy it anywhere — Cloudflare
   Registrar sells at cost (~$10/yr), or use a cheaper registrar and change
   nameservers to Cloudflare.
2. On the VM:

```bash
cloudflared tunnel login            # opens a URL, pick your domain
cloudflared tunnel create marketviewer
cloudflared tunnel route dns marketviewer marketviewer.example.com
mkdir -p ~/.cloudflared
```

3. Create `~/.cloudflared/config.yml` (replace the tunnel ID printed by
   `tunnel create`):

```yaml
tunnel: <TUNNEL_ID>
credentials-file: /home/ubuntu/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: marketviewer.example.com
    service: http://localhost:5173
  - service: http_status:404
```

4. Test it in the foreground first:

```bash
cloudflared tunnel run marketviewer
```

   Open `https://marketviewer.example.com` — it should load.

---

## Step 5 — Make it run forever (systemd)

**MarketViewer** — create `/etc/systemd/system/marketviewer.service`:

```ini
[Unit]
Description=MarketViewer local server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/marketviewer
ExecStart=/usr/bin/node server.mjs
Restart=always
RestartSec=5
Environment=PORT=5173

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now marketviewer
sudo systemctl status marketviewer     # active (running)
```

**Tunnel** — Option A (quick tunnel), create `/etc/systemd/system/mv-tunnel.service`:

```ini
[Unit]
Description=Cloudflare quick tunnel for MarketViewer
After=network-online.target marketviewer.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/cloudflared tunnel --url http://localhost:5173 --no-autoupdate
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now mv-tunnel
journalctl -u mv-tunnel -f          # the public URL is in this output
```

For Option B (named tunnel) instead:

```bash
sudo cloudflared --config /home/ubuntu/.cloudflared/config.yml service install
sudo systemctl enable --now cloudflared
```

Both services now survive reboots. Verify from any device: open the tunnel
URL, check charts and a quote load.

---

## Day-2 operations

**Update the app** (after pulling new iterations):

```bash
cd /opt/marketviewer && git pull
sudo systemctl restart marketviewer
```

**Logs:**

```bash
sudo journalctl -u marketviewer -f
```

**Back up your secrets** (the only thing not in git): download `.env` from
the VM once and store it safely — everything else is reproducible from git.

**Stop paying attention to it:** nothing to do. Always Free resources stay
free as long as you don't create non-micro shapes or extra boot storage.
Oracle occasionally reclaims *idle* Always Free capacity — this service
running 24/7 counts as active use, but if your VM ever disappears, creating
a new one from this guide takes ~10 minutes.

---

## Security notes

- **Tunnel = no open inbound ports.** The VM only makes outbound
  connections, so there is nothing for scanners to hit except SSH (keep it
  key-only; optionally restrict port 22 to your own IP in the security list).
- **`.env` stays on the server.** It is gitignored — never commit it, never
  paste it into chat.
- **The app has no login of its own.** Anyone who has the tunnel URL can use
  your instance and spend your data quota (and your Dhan token). Options, in
  order of effort:
  1. Use the random Option-A URL and treat it as a password (it changes on
     restart, so it never leaks via referrers or history for long).
  2. Put **Cloudflare Access** in front (Zero Trust free plan, up to 50
     users): One-time PIN / Google login before the page loads — zero code
     changes, set it up in the Cloudflare Zero Trust dashboard for your
     hostname.
  3. On a shared instance, skip `.env` so no Dhan token exists to abuse.

## Honest data caveats (same as running locally, plus one)

- **NSE often blocks datacenter IPs** (its WAF 403s cloud ranges). Search,
  batch quotes and some NSE endpoints may fail from Oracle's IP — the app is
  built to degrade to the next provider instead of breaking, and Dhan's real-
  time feed is unaffected. This is a data-source policy, not something a
  deployment can fix; do not hammer nseindia.com from the server (scans run
  in your browser and are already rate-limited by design).
- Yahoo's delayed feed works fine from datacenters but throttles bursts.
- `/api/universe` caches the NSE equity list for a day, so scans stay cheap.
- Google Sheet watchlist sync works unchanged — the server fetches the sheet.

## Where the "hidden costs" actually come from

Avoid these and the bill stays $0:

| Trap | Why it bills |
|---|---|
| Picking a non-micro/gpu/bare-metal shape on Oracle | charged per hour |
| Leaving a paid load balancer or extra boot volume (>200 GB total) | charged per hour/GB |
| Render / Railway / Fly.io "free" tiers | need a credit card, sleep after inactivity, credits expire |
| A paid domain you forgot to renew | auto-renews at ~$15–40/yr |
| A "free" VPS trial that converts to paid after 30–90 days | card on file, auto-charge |

## Alternatives (all fine, all $0-ish)

| Option | Pros | Cons |
|---|---|---|
| **Your own PC + quick tunnel** (`cloudflared tunnel --url http://localhost:5173` on Windows) | zero servers, 2 minutes to set up | PC must stay on; home IP not exposed (tunnel is outbound) |
| Oracle Always Free (this guide) | 24/7, no hardware to keep on | 1 GB RAM; NSE may block the IP |
| Oracle Always Free **ARM A1** (up to 4 OCPU / 24 GB) | much more headroom | "Out of capacity" is common; Oracle reclaims idle A1 sooner |
| Google Cloud free e2-micro | generous always-free egress in some regions | free tier changes; US regions only |
| GitHub Pages / Netlify / Cloudflare Pages | simplest hosting | **not possible** — this app needs `server.mjs` for the data proxy |
