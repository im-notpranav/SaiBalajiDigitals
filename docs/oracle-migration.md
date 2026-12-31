# Moving the API and database to Oracle Cloud

Plan written 2026-11-30. The API and database moved on 2026-12-01, and the website followed.

> **Since 2026-12-25** the Cloudflare Worker files (`wrangler.json` and `worker/`) are no longer in
> the repository: the Oracle server serves the website. Parts 1 to 6 are kept as the record of the
> move, and their steps about the Worker and `API_ORIGIN` no longer apply. Cloudflare R2 is still
> used for files and backups.

## The result

| What | Where |
| --- | --- |
| Website pages | Oracle server (was Cloudflare) |
| API | Oracle server (was Render) |
| Database | Oracle server, PostgreSQL 18 (was Neon) |
| Photos and files | Cloudflare R2 (no change) |
| Nightly database backups | Cloudflare R2, `backups/db/`, kept 14 days |
| Email / WhatsApp | Brevo / AskEva (no change) |

The browser talks only to the Oracle server. Caddy serves the website and passes `/api/*` to the API
on the same machine.

Files: `deploy/oracle/` holds `setup.sh` (one-time server setup), `deploy.sh` (every release),
`move-db.sh` (copy Neon in, or restore a backup), `backup.sh` with its systemd timer,
`sbd-api.service`, `Caddyfile` and `api.env.example`.

## Before you start

- **Card.** Visa or Mastercard with international online payments on. A small hold is refunded.
  RuPay, prepaid and virtual cards are often refused.
- **Neon's Postgres version.** Neon runs 18 (checked 2026-12-01), and `setup.sh` installs 18.
  The server's Postgres must be the same or newer, or `pg_dump` refuses to copy.
- **Render's settings.** Render, service, Environment. Every value goes into the new server's
  `/etc/sbd/api.env`. Copy them from the dashboard straight into the server; do not keep them in a
  file on your PC.
- **A domain (optional).** `api.<your-domain>` from GoDaddy. Without one, `setup.sh` uses
  `<ip>.sslip.io`, which also gets a real HTTPS certificate.

## Part 1: account (you)

1. Go to oracle.com/cloud/free, Start for free, country India.
2. **Home region: India South (Hyderabad).** It cannot be changed later, and free servers only
   exist in the home region.
3. When the account is ready: Billing, Upgrade to **Pay As You Go**. Oracle can reclaim idle
   servers on free-only accounts (CPU, network and memory all under 20% for 7 days, which our API
   would be at night). Always Free resources stay free after the upgrade.
4. Billing, Budgets: create a budget of ₹100 a month with an email alert at 1%, so any charge at
   all is noticed the same day.

## Part 2: server (Oracle console)

5. Networking, Virtual cloud networks, **Start VCN Wizard**, "Create VCN with Internet
   Connectivity". Defaults are fine.
6. Compute, Instances, **Create instance**:
   - Image: **Canonical Ubuntu 24.04** (the aarch64 one).
   - Shape: Ampere, **VM.Standard.A1.Flex**, **2 OCPU, 12 GB**. It must say "Always Free-eligible".
   - Networking: the VCN from step 5, public subnet, **assign a public IPv4 address**.
   - SSH keys: upload your public key (on the PC: `ssh-keygen -t ed25519`, then the `.pub` file).
   - Boot volume: 50 GB.
   - "Out of capacity": try another availability domain, or retry later; it can take a few tries.
     1 OCPU / 6 GB also carries our load.
7. Make the IP permanent: instance, Attached VNICs, the VNIC, IPv4 addresses, edit, **Reserved
   public IP**, create one. Check it shows no charge.
8. Open the ports: the VCN, Security Lists, Default, **Add Ingress Rules**: source `0.0.0.0/0`, TCP,
   ports **80** and **443**. Port 22 is already open; narrow its source to your office IP if it is
   fixed.
9. Optional, with a domain: GoDaddy DNS, add **A**, name `api`, value = the reserved IP, TTL 1/2 hour.

## Part 3: set up the server

From the project folder on the PC:

```powershell
scp -r deploy/oracle ubuntu@<server-ip>:~/oracle
ssh ubuntu@<server-ip>
```

On the server:

```bash
sudo bash ~/oracle/setup.sh api.<your-domain>   # or with no argument for <ip>.sslip.io
```

At the end it prints a key.

10. GitHub, repository, Settings, Deploy keys, **Add deploy key**: paste it, leave "Allow write
    access" **off**.
11. `sudo nano /etc/sbd/api.env`: fill in every empty value from Render. Keep each value in single
    quotes. For now keep `WHATSAPP_MODE='log'`, `SMTP_HOST=''` and `BREVO_API_KEY=''`, so this copy
    can never send a message.
12. `sudo bash ~/oracle/deploy.sh`. It clones the code, installs, builds, runs migrations, starts the
    API and checks `/health`. From now on use `sudo bash /opt/sbd/app/deploy/oracle/deploy.sh`.
13. From the PC: `curl https://api.<your-domain>/health` should answer.

## Part 4: rehearsal (any day, nobody notices)

14. `sudo bash /opt/sbd/app/deploy/oracle/move-db.sh --from-neon`, paste Neon's **direct** URL
    (Neon console, Connect, connection pooling **off**). It only reads Neon. It copies everything,
    compares the rows of every table, and leaves the API stopped. Minor differences are expected
    here because Render is still writing.
15. `sudo systemctl start sbd-api`, then test against the server directly: log in through a test
    copy of the Worker, or with curl. Do not do real work on it; it is thrown away on move day.
16. `sudo systemctl start sbd-backup`, then `journalctl -u sbd-backup -n 20`: the backup should
    appear in R2 under `backups/db/`.
17. Note how long step 14 took. That is roughly the downtime on move day.

## Part 5: move day (about 30 minutes of downtime, after office hours)

18. Tell staff the app is down for half an hour.
19. **Render, service, Settings, Suspend.** From here nothing writes to Neon, and Render stops
    sending WhatsApp and email.
20. On the server: `sudo nano /etc/sbd/api.env`, set the real email values (the `SMTP_` ones, or
    `BREVO_API_KEY`) and `WHATSAPP_MODE` to the value Render had.
21. `sudo bash /opt/sbd/app/deploy/oracle/move-db.sh --from-neon --start`. Every table must match.
    If not, stop here and resume Render; nothing is lost.
22. On the PC, in `wrangler.json`, set `"API_ORIGIN": "https://api.<your-domain>"`, then commit and
    push to `main`. Cloudflare deploys it in about a minute.
23. AskEva: if the delivery-report webhook points at `saibalajidigitals.onrender.com`, change it to
    the new address (same path and `?key=`).
24. Log in as each role and open the dashboard, orders, Weekly Grid and a payment attachment.
25. Tell staff it is back. They may need to log in again only if `JWT_SECRET` was copied wrongly.

**Rollback** (any time in the first two weeks): change `API_ORIGIN` back to the Render address, push,
then resume Render. Anything entered on the new server since the move would have to be re-entered,
so decide quickly.

## Part 6: after the move

26. Keep Render suspended and Neon untouched for **two weeks**, then delete both.
27. Oracle, Storage, Boot volumes, the server's volume: assign a **backup policy** (weekly; the
    free tier allows 5 backups in total).
28. A free uptime monitor (e.g. UptimeRobot) on `https://api.<your-domain>/health`.
29. Once a month: `df -h` (disk), `sudo apt list --upgradable`, and copy one backup from R2 to the
    office PC (`C:\Users\ASUS\Documents\SBD-backups\`).
30. Once, soon after the move: restore last night's backup to prove it works (below).

## Everyday use

| Task | Command (on the server) |
| --- | --- |
| Release new code | `sudo bash /opt/sbd/app/deploy/oracle/deploy.sh` (after pushing to `main`) |
| Roll code back | `sudo bash /opt/sbd/app/deploy/oracle/deploy.sh <commit>` (not past a migration) |
| API log | `journalctl -u sbd-api -f` |
| Restart API | `sudo systemctl restart sbd-api` |
| Backup now | `sudo systemctl start sbd-backup` |
| Slowest queries | `sudo -u postgres psql -d sbd_oms -c "SELECT calls, round(mean_exec_time) ms, left(query,80) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 15"` |

Pushing to `main` releases nothing. The website and the API both change when `deploy.sh` runs.
Automating that from GitHub Actions is a later step.

## Restore a backup

Last night's local copies are in `/var/backups/sbd/` (3 days). Older ones are in R2, `backups/db/`:
download one in the Cloudflare dashboard and `scp` it to the server, or on the server:

```bash
sudo bash -c 'set -a; . /etc/sbd/api.env; set +a;
  export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_R2_ENDPOINT=https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com
  export RCLONE_CONFIG_R2_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY
  rclone ls r2:$R2_BUCKET/backups/db'
```

then `rclone copy` the file you need into `/var/backups/sbd/`. Restore it with:

```bash
sudo bash /opt/sbd/app/deploy/oracle/move-db.sh --from-file /var/backups/sbd/<file>.dump --start
```

## Performance work in the same release

- **On the server:** the database is on the same machine (no network round trip per query); 15
  database connections instead of 5; Postgres tuned to the server's memory; `pg_stat_statements`
  on; queries over 500 ms logged.
- **In the code:** dashboards, sidebar counts and master-data lists are cached for a short time
  (`apps/api/src/utils/response-cache.ts`). Any successful change clears the cache, so nobody sees
  their own change missing. Set `RESPONSE_CACHE='off'` in `/etc/sbd/api.env` and restart to turn it
  off.
- **Already in place:** built website files are cached by browsers for a year
  (`apps/web/public/_headers`).
- **After the move:** run the load test (`apps/api/tests/load/run.ts`) against a copy on the server,
  and read `pg_stat_statements` after a week of real use to choose any indexes.

## The website on bms.saibalajidigitals.com (added 2026-12-01, renamed 2026-12-15 and 2026-12-28)

The site was first on `oms.saibalajidigitals.com`. On 2026-12-15 it moved to
`crm.saibalajidigitals.com`, and from 2026-12-28 to `bms.saibalajidigitals.com`. Each time the old
address is removed (see "Changing the site address" below).

The domain's DNS is at GoDaddy, and a Cloudflare Worker can only take a custom domain whose DNS
Cloudflare runs. So the Oracle server serves the website too, on `bms.saibalajidigitals.com`:
Caddy serves the built site from `/srv/sbd-web` and passes `/api/*` to the API on the same
machine (`deploy/oracle/Caddyfile.web`, which repeats `apps/web/public/_headers`).

1. GoDaddy DNS: **A**, name `bms`, value `140.245.200.120`.
2. On the server: `sudo bash /opt/sbd/app/deploy/oracle/setup.sh api.saibalajidigitals.com bms.saibalajidigitals.com`
3. `/etc/sbd/api.env`: add `https://bms.saibalajidigitals.com` to `CLIENT_URL` (comma-separated)
   and set `APP_URL='https://bms.saibalajidigitals.com'`.
4. `sudo bash /opt/sbd/app/deploy/oracle/deploy.sh`, which now also builds and publishes the website.

From then on `deploy.sh` updates both the API and the website.

### Changing the site address

The address lives in four places: the GoDaddy A record, the Caddy config (written by `setup.sh`
from its second argument), `CLIENT_URL` / `APP_URL` / `VAPID_SUBJECT` in `/etc/sbd/api.env`, and the
Android apps (`host` in `android/app/src/main/res/values/strings.xml` and `launchUrl` in
`android/app/build.gradle`). Bring the new address up first, then
remove the old one. The Android app opens only the address built into it, so publish a new APK
before the old address goes. Browser logins, push alerts and iPhone home-screen icons are tied to
the address: people sign in again, allow alerts again and add the icon again.

## Risks to keep in mind

- One machine holds the API and the database. If it dies, rebuild with Parts 2 and 3 and restore
  the latest backup: about an hour, losing at most a day of data. Backups are what make that true,
  so check step 30.
- Oracle's free allowance has been cut before (from 4 to 2 cores in 2026). If it changes again,
  the same scripts work on any Ubuntu server.
