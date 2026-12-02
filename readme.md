# Portfolio Website (leighcie.com)

Personal portfolio website showcasing work experience, projects, and contact information. Built with HTML, CSS, and JavaScript, served by a small Node.js server on a GCP VM.

**The short version:** HTTPS certificates renew and load by themselves, the site restarts itself after crashes and reboots, and Google Cloud emails you if the site goes down or the certificate is about to expire. If you haven't had an email, there is nothing to check.

## Infrastructure

| | |
|---|---|
| Hosting | GCP Compute Engine, project `pmweb-6808`, VM `instance-1` (zone `us-east5-a`, IP 34.162.22.45), Debian 11 |
| Domains | `www.leighcie.com` (main) and `leighcie.com` (redirects to www) |
| Web server | Node.js 18 + Express (`main-server.js`), kept running by **pm2** |
| HTTPS | Let's Encrypt certificate covering both domains, renewed by **certbot** (snap version) |
| Monitoring | GCP Uptime checks + email alerts to leighciegregg@gmail.com |

## How it works

```
visitor ──► port 80  (main-server) ── /.well-known/acme-challenge/* → files certbot puts in /var/www/letsencrypt
                                   └─ everything else → 301 redirect to https://www.leighcie.com
        ──► port 443 (main-server) ── leighcie.com/*        → 301 redirect to https://www.leighcie.com
                                   ├─ /clauseassist/api/*   → proxied to clauseassist-api on port 3001
                                   ├─ /clauseassist/*       → React build in /var/www/leighcie.com/clauseassist
                                   ├─ /apispec/*            → /var/www/leighcie.com/apispec
                                   └─ everything else       → this repo (/home/leighciegregg/my-website)
```

Two pm2 processes run on the server (user `leighciegregg`):

- **main-server**: `/home/leighciegregg/main-server.js` (copy of [`server/main-server.js`](server/main-server.js) in this repo). Handles ports 80 and 443 as shown above.
- **clauseassist-api**: `/var/www/leighcie.com/clauseassist-api/server.js`. Express API on port 3001 that handles Claude AI calls for the clause analyzer. Its API key is in `.env` next to it, which is **not** in this repo and must never be committed.

The site doesn't serve hidden files (`.git`, `.env`, …), this readme, or the `server/` folder, even though they live in the same folder as the site.

### Automatic HTTPS renewal (why you don't need to check it)

1. **certbot renews.** The `snap.certbot.renew.timer` systemd timer runs `certbot renew` twice a day. When the certificate is within ~30 days of expiring, certbot gets a new one from Let's Encrypt. It proves ownership by dropping a file in `/var/www/letsencrypt`, which main-server serves on port 80 (the "webroot" method). Renewal settings: `/etc/letsencrypt/renewal/www.leighcie.com.conf`.
2. **main-server loads it without restarting.** Two independent ways:
   - certbot's deploy hook `/etc/letsencrypt/renewal-hooks/deploy/reload-main-server.sh` (copy of [`server/reload-main-server.sh`](server/reload-main-server.sh)) sends main-server a `SIGHUP`, and it switches certificates instantly.
   - Even if the hook fails, main-server re-reads the certificate files every hour and switches if they changed.

   You'll see `Loaded renewed TLS certificate` in `pm2 logs main-server` when this happens.
3. **Monitoring is the safety net.** If both of the above ever fail, the "certificate expires in < 14 days" alert emails you with ~2 weeks to spare.

### Staying up after crashes and reboots

- pm2 restarts main-server or clauseassist-api automatically if they crash (main-server waits a little longer each time if a crash repeats).
- The `pm2-leighciegregg` systemd service starts pm2 at boot and restores the saved process list (`~/.pm2/dump.pm2`). Tested with a full VM reboot on 2026-12-02: the site was back in under 30 seconds.
- Node 18 (`~/.nvm/versions/node/v18.20.8/bin/node`) has permission to use ports 80/443 (`cap_net_bind_service`). main-server is pinned to that Node in pm2. The system's `/usr/bin/node` is an old v12 that **can't** use those ports, so always start main-server the way shown below.

### Monitoring and alerts

GCP Console → **Monitoring → Uptime checks / Alerting**. Every 5 minutes, from several regions:

| Uptime check | Expects |
|---|---|
| leighcie.com HTTPS (www) | `https://www.leighcie.com/` → 200, valid certificate |
| leighcie.com HTTPS (no www) | `https://leighcie.com/` → 301, valid certificate |
| leighcie.com HTTP redirect | `http://www.leighcie.com/` → 301 |

Alert policies (email to leighciegregg@gmail.com):
- **leighcie.com is DOWN**: a check has been failing from more than one region for 5 minutes.
- **leighcie.com certificate expires in < 14 days**: renewal is not working.

## Deploying changes

**Portfolio site (this repo):** just push to GitHub. A root cron job on the server (`*/3 * * * * cd /home/leighciegregg && sudo ./deploy.sh`) runs `git pull` in `~/my-website` every 3 minutes. No restart is needed. If a change doesn't show up, hard refresh (Ctrl+Shift+R).

**Updating the server itself** (`server/main-server.js`): the auto-pull does **not** reload the running server. After pushing, SSH in and run:

```bash
cp ~/my-website/server/main-server.js ~/main-server.js
pm2 restart main-server
pm2 logs main-server --lines 5      # should show "HTTP on port 80" and "HTTPS on port 443"
```

To try a change without touching the live site first: `HTTP_PORT=8080 HTTPS_PORT=8443 ~/.nvm/versions/node/v18.20.8/bin/node ~/main-server.js`

**Clause analyzer:**
1. Build the React app locally: `npm run build` in the project folder.
2. Zip the build folder and upload it to `~/` via the GCP SSH console.
3. Extract: `sudo unzip -o ~/build.zip -d /var/www/leighcie.com/clauseassist`
4. If its `server.js` changed, upload it and run: `pm2 restart clauseassist-api`

## Getting onto the server

- Browser: GCP Console → Compute Engine → VM instances → **SSH** next to `instance-1`.
- Your PC: `gcloud compute ssh instance-1 --zone us-east5-a`. This logs in as your Windows username, so prefix pm2 commands with `sudo -u leighciegregg -i`, e.g. `sudo -u leighciegregg -i pm2 list`.

## When something goes wrong

```bash
pm2 list                                   # both processes should be "online"
pm2 logs main-server --lines 30            # errors from the web server
sudo ss -ltnp | grep -E ':(80|443|3001)'   # who is using the ports (should be node)
sudo certbot certificates                  # certificate domains + expiry date
```

- **Certificate expired / about to expire:** run `sudo certbot renew` and read the error. If it says the cert is "not due" but the site still shows an old one, run `pm2 sendSignal SIGHUP main-server` (or `pm2 restart main-server`).
- **Test renewal end to end (safe, issues nothing):** `sudo certbot renew --dry-run`
- **main-server won't start with `EACCES` on port 80:** it was started with the wrong Node. Fix:
  ```bash
  pm2 delete main-server
  pm2 start ~/main-server.js --name main-server --cwd ~ --interpreter ~/.nvm/versions/node/v18.20.8/bin/node --exp-backoff-restart-delay=200
  pm2 save
  ```
- **`EADDRINUSE` on port 80/443:** something else grabbed the port. Check with `sudo ss -ltnp`. nginx and the old Python server are disabled for this reason and should stay that way.
- **After changing pm2 processes:** always run `pm2 save`, or the change is lost at the next reboot.
- **Clause analyzer API not working:** `pm2 logs clauseassist-api --lines 20`, and check the key exists in `/var/www/leighcie.com/clauseassist-api/.env`.

## History: what was retired (Dec 2026)

The site went down in Nov 2026 because the certificate renewed fine but the Node server kept the old one in memory until it expired. These leftovers were cleaned up:

- **Old Python server** (`httpsserver.py`, `https-server` systemd service): removed. Its service had been crash-looping every 3 seconds trying to take port 443, and the old renewal hook restarted it instead of the Node server.
- **nginx**: disabled at boot (it had been failing since July 2026 and could have grabbed ports 80/443 after a reboot).
- **apt certbot 1.12** timer: disabled. Only the snap certbot renews now.
- Backups of the old configs are in `/root/site-backup-20261202-1430/` on the VM.

## Structure

```
this repo  (/home/leighciegregg/my-website on the VM)
├── index.html, case-studies.html, ...   # the site
├── js/, images, resume PDF
└── server/                              # not served publicly
    ├── main-server.js                   # source of ~/main-server.js
    └── reload-main-server.sh            # source of the certbot deploy hook

/home/leighciegregg/
├── main-server.js        # running copy of server/main-server.js
├── deploy.sh             # git pull, run by root cron every 3 min
└── node_modules/         # express, http-proxy

/var/www/leighcie.com/
├── clauseassist/         # React build (static files)
├── clauseassist-api/     # Express API server (.env holds CLAUDE_API_KEY)
└── apispec/
/var/www/letsencrypt/     # certbot webroot for renewal challenges
/etc/letsencrypt/         # certificates, renewal config, hooks
```

## Worth doing someday

- The VM runs **Debian 11**, which stopped getting security updates in Aug 2026, and **Node 18** is also past end of life. Neither affects HTTPS renewal, but upgrading (or moving to a fresh Debian 12 VM) is a good idea eventually.

## Contact

- Email: leighciegregg@gmail.com
