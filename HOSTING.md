# Putting Child ERP on shared web hosting (Hostinger, Namecheap "Stellar", and similar)

Use this when you have a normal web-hosting plan instead of a VPS. For a VPS, see DEPLOY.md.

> **Honest note.** The app itself is tested for this (it starts on the port the host gives it, keeps its data
> outside the app folder, and backs itself up daily). The clicks inside your host's control panel
> are written from the host's public help pages, and **not tested on your account**, so a button may be named
> slightly differently. If a step does not match what you see, send a screenshot.

## 0. Check that your plan can run it

The app is a **Node.js** program, so the plan must offer **Node.js apps**.

- **Hostinger:** hPanel -> *Websites* -> *Add website* -> **Node.js Apps**. Hostinger says Node.js apps are on
  **Business** web hosting and **Cloud** plans. If you do not see "Node.js Apps", upgrade the plan first.
- **Namecheap "Stellar", "Stellar Plus", "Stellar Business":** cPanel -> **Setup Node.js App**.
  (*Stellar* is a Namecheap plan name. If your plan is from Hostinger, ignore this line.)
- The Node.js version must be **22.13 or newer, best 24**. The app uses Node's built-in database (`node:sqlite`).
  If your host's list stops at 20 or lower, this plan cannot run the app: use a VPS.

Shared-hosting limits to know (from Hostinger's help pages): one Node process per app, **no Docker**, you cannot
choose your own port, a request is cut after 120 seconds, and CPU/memory are shared with other sites.
That is fine for a demo, a pilot and a few small companies. When you sell to many, move to a VPS (DEPLOY.md).

## 1. Make the upload file (on your PC)

```powershell
cd "D:\OTHER PROJECTS\child erp\erp"
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\make-hosting-zip.ps1
```

This creates `tmp\hosting\childerp-upload.zip` (about 0.2 MB). It has **only the app's code**: no database, no
passwords, no keys. The host installs the rest itself.

## 2. Create the data folder (this protects your customers' data)

The app keeps companies, invoices and backups in a **data folder**. Keep it **outside the app's folder**, so
re-uploading a new version can never delete it.

In the host's **File Manager**, go to your home folder (the same level as `public_html` or `domains`) and create a
folder called `erp-data`. Note its **full path**, for example `/home/u123456789/erp-data`.

## 3. Create the Node.js app

**Hostinger:** *Add website* -> *Node.js Apps* -> choose **Upload your website files** -> upload the ZIP (or choose
*Import Git repository* if your code is on GitHub and you have made it private and allowed Hostinger).
Framework: **Next.js** (or "Other"). Node version: **24** (or the highest you can pick, at least 22).
Build command: `npm run build`   Start command: `npm start`

**Namecheap / cPanel:** *Setup Node.js App* -> *Create application*. Node version 22 or 24. Application root:
`childerp` (upload the ZIP there with File Manager and *Extract*). Startup file: `server.js`. Then press
*Run NPM Install*. Because shared servers are small, build on your PC instead: run `npm run build` on your PC,
then also upload the `.next` folder.

## 4. Settings (environment variables)

Add these in the app's settings page on the host:

| Name | Value |
|---|---|
| `ERP_DATA_DIR` | the full path from step 2, e.g. `/home/u123456789/erp-data` |
| `AUTO_BACKUP` | `1` (the app then makes one backup a day in `erp-data/backups`) |
| `SIGNUP_CODE` | a long random code. Only people you give it to can create a company |
| `FBR_ENC_KEY` | 64 random letters/numbers from 0-9 and a-f. **Save a copy somewhere safe** (see below) |
| `KEEP_BACKUPS` | `14` (optional) |

A quick way to make `FBR_ENC_KEY` on your PC (PowerShell):

```powershell
-join ((1..64) | ForEach-Object { '0123456789abcdef'[(Get-Random -Maximum 16)] })
```

**Why keep a copy of `FBR_ENC_KEY`:** your customers' FBR tokens are saved scrambled with it. If you lose it,
every customer must paste their token again.

## 5. Start it and check

1. Press **Deploy / Restart**. The first build can take several minutes.
2. Open `https://YOUR-DOMAIN/api/health`. You should see `{"ok":true}`. This also proves the data folder can be written to.
   If you see `{"ok":false}`, the `ERP_DATA_DIR` path is wrong or not writable.
3. Open `https://YOUR-DOMAIN`, click **Create an account**, enter your **SIGNUP_CODE**, and make your company.
4. Next day, look inside `erp-data/backups`: there should be a file `erp-YYYY-MM-DD_HHMM.db`.
   **Download one now and then** to your own PC. A backup on the same server does not protect you if the server is lost.

## 6. Domain and the padlock

Point your domain to the host (the host's panel shows how) and turn on its **free SSL**. FBR needs `https`.

## 7. Updating the app later

Upload the new ZIP over the old files (the data folder is separate, so it is safe), then press **Restart**.
New tables are added automatically at the next start.

## If something goes wrong

- **White page / 500:** open the app's **logs** in the panel. The most common cause is a Node version below 22.
- **"data folder" error:** check `ERP_DATA_DIR`.
- **First page is slow after a quiet time:** shared hosts put idle apps to sleep. This is normal.
- **Build fails with "out of memory":** build on your PC (`npm run build`) and upload the `.next` folder too.
