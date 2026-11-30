# Putting Child ERP online

One server runs everything: the app, a daily backup, and Caddy, which gives you HTTPS (the padlock)
for free and renews it automatically. You need about 30 minutes the first time.

## What you need to buy (you do this; it needs your card and accounts)

1. **A server (VPS)** running **Ubuntu 24.04** with at least **2 GB RAM** (about US$6–12 a month).
   Choose a data centre close to Pakistan, e.g. Singapore, Bangalore or Dubai/Bahrain if offered
   (DigitalOcean, Vultr, Linode/Akamai, Hetzner and Contabo all work). You get an **IP address**
   and a root password or SSH key.
2. **A domain name**, e.g. `childerp.pk` (from a PKNIC reseller) or `childerp.com` (Namecheap,
   Cloudflare, etc.). In the domain's DNS settings add an **A record**: name `@` (or `erp`),
   value = your server's IP address. It can take up to an hour to start working.

## Set up the server (copy and paste these, one at a time)

Connect from Windows PowerShell (replace the IP):

```
ssh root@YOUR.SERVER.IP
```

Then on the server:

```
# 1. Install Docker and open the firewall for web traffic
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable

# 2. Get the app
git clone https://github.com/nomanayubb/childerp.git
cd childerp

# 3. Settings
cp .env.example .env
openssl rand -hex 32          # copy the output: this is your FBR_ENC_KEY
nano .env                     # fill in DOMAIN, SIGNUP_CODE and FBR_ENC_KEY, then Ctrl+O, Enter, Ctrl+X

# 4. Start everything (the first time takes a few minutes)
docker compose up -d --build
docker compose ps             # app, backup and caddy should show "running" / "healthy"
```

Open `https://YOUR-DOMAIN` in a browser. Create your company (it asks for the sign-up code you
set). Give that code only to customers you have signed up.

**Keep your FBR_ENC_KEY safe** (e.g. in your password manager). It unlocks the FBR tokens your
customers save. If it is lost, they simply paste their tokens again.

## Updating to a new version

```
cd childerp
git pull
docker compose up -d --build
```

Your data is kept: it lives in the Docker volume `erp_data`, not in the code folder.

## Backups

A backup of the whole database is made every 24 hours (newest 14 kept) inside the server.
**Also copy them off the server** regularly, because a backup on the same machine does not help
if the machine is lost:

```
cd childerp
docker compose cp app:/app/data/backups ./backups      # copies them into ~/childerp/backups
```

Then download that folder to your PC with WinSCP or `scp -r root@YOUR.SERVER.IP:childerp/backups .`

Restore (only if needed): stop the app, put the chosen backup back as `erp.db`, start again:

```
docker compose stop app
docker compose cp ./backups/erp-YYYY-MM-DD_HHMM.db app:/app/data/erp.db
docker compose start app
```

## Moving your existing test data from your PC (optional)

Your PC's data is `erp/data/erp.db`. To start the server with it, copy it to the server
(`scp data/erp.db root@YOUR.SERVER.IP:childerp/`), then before the first login:

```
docker compose stop app
docker compose cp erp.db app:/app/data/erp.db
docker compose start app
```

If FBR tokens were saved on your PC, they were encrypted with the key in `data/.secret-key`;
put that same value in FBR_ENC_KEY on the server, or re-enter the tokens.

## Useful commands

| What | Command |
| --- | --- |
| See if it is running | `docker compose ps` |
| See the app's recent messages | `docker compose logs --tail 100 app` |
| Restart | `docker compose restart app` |
| Health check | `curl https://YOUR-DOMAIN/api/health` → `{"ok":true}` |

## Good to know

- Sign-ins are limited to 5 wrong passwords per account (30 per connection) every 15 minutes.
- The database is SQLite: simple and fast for one server with many small companies. If you grow
  to hundreds of busy customers, move to PostgreSQL (only `lib/db.ts` talks to the database).
- FBR digital invoicing goes straight from the server to FBR. If FBR/PRAL asks for your server's
  fixed (static) IP address, it is the IP of this VPS.
