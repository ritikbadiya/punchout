# Punch Out Time Panel

Live at **https://punchout.badiya.in** (once deployed, see below).

Upload the day's access-control **IN REPORT** (.xlsx). The site finds each
employee's first punch-in, adds **8 hr 31 min**, and makes `time.jpg` for the
office panel. Employees are listed A–Z, two columns, as on the current panel.

- The image is always exactly **1456 × 832 pixels**, the size the office display accepts.
- A PC and a phone make **the same image**: the font ships with the site
  (`public/fonts/`) and the image settings are stored on the server, not per browser.
- The Excel file is read **in the browser only**. Attendance data is never uploaded.
- Only the employee list and the image settings are stored on the server.
- Adding, deleting or ignoring names, and changing image settings, needs the
  **admin password**. The server checks the password, so it can't be bypassed
  from the browser.

## Daily use

1. Open the site and drop in the report (on a phone, tap to choose the file).
2. Check the preview, then click **Download time.jpg** and load it onto the panel.
3. If the **New names** box appears, unlock **Admin**, check Sh./Sm. and the
   spelling, then click **Add selected**. Use **Ignore** for people who should
   never be on the panel. Contractors and security cards are hidden by default.

**Image settings** appear when admin is unlocked. You can change the 8 hr 31 min,
how seconds are treated, the heading, columns, colours and name style. The preview
shows changes straight away, but they apply to other devices only after you click
**Save for everyone**. The image size is fixed at 1456 × 832 and can't be changed here.

## Test on this PC and your phone

Python is all you need.

1. Double-click `start-local-server.bat` (or run `python local-server.py`).
2. The window shows two addresses: one for this PC and one for your phone,
   e.g. `http://192.168.1.5:8080`. The phone must be on the **same Wi-Fi**.
3. The admin password is shown in the window too. It is stored in `.dev.vars`,
   and you can edit that file to change it.
4. If Windows asks about the firewall, allow **Python** on **Private networks**.
   If the phone can't connect, check the PC's Wi-Fi is set to "Private".

The local employee list and settings are saved in `local-data.json`. Delete that
file to go back to the starting list (`public/seed.js`) and default settings.

## Go live on punchout.badiya.in (Cloudflare Pages, free)

GitHub Pages can only serve fixed files. It can't save a shared employee list or
check a password safely. Cloudflare Pages serves the same static site **plus** a
small server function (`functions/api/employees.js`) and a key-value store (KV)
for the list. All of this fits easily in the free plan.

1. **Put the code on GitHub.** Push this `punch-panel` folder to a repository
   (a private one is fine). `.gitignore` keeps out the local password and data.
2. **Create the store.** In the Cloudflare dashboard go to *Storage & Databases → KV →
   Create*, and name it e.g. `punch-panel-roster`.
3. **Create the site.** Go to *Workers & Pages → Create → Pages → Connect to Git*
   and pick the repository. Then set:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: **`public`**
4. **Connect the store and set the password.** In the Pages project go to
   *Settings*:
   - *Bindings → Add → KV namespace*: variable name **`ROSTER`**, then pick the
     namespace from step 2.
   - *Variables and Secrets → Add*: type **Secret**, name **`ADMIN_PASSWORD`**,
     value = a strong password.
   - Then *Deployments → latest → Retry deployment* so these take effect.
5. **Add your domain.** Go to *Custom domains → Set up a custom domain* and
   enter **`punchout.badiya.in`**.
   - If badiya.in's DNS is already on Cloudflare, this is one click.
   - Otherwise, add a CNAME record where badiya.in's DNS is managed:
     name **`punchout`**, target **`<project-name>.pages.dev`** (shown in the
     Pages project). HTTPS is set up automatically.

Each push to GitHub then redeploys the site automatically. The first time an
admin adds, deletes or ignores a name, or saves the image settings, the starting
list is saved to KV. After that, `seed.js` is no longer used.

**Undo:** each save also keeps the previous list in KV under `roster:previous`.
You can view it under *KV → your namespace* if something is deleted by mistake.

**Optional, keep the whole site private:** the page and the employee names can be
opened by anyone who has the link. To limit it to specific people, put the domain
behind *Cloudflare Zero Trust → Access* (free for up to 50 users). Each person
then signs in with an emailed code.

## Files

| Path | What it is |
|---|---|
| `public/index.html`, `styles.css`, `app.js` | The site: reads the report, matches names, draws the image |
| `public/seed.js` | Starting employee list (empty: add employees from a report) |
| `public/fonts/` | Carlito Bold (same letter widths as Calibri), SIL Open Font License |
| `public/vendor/xlsx.full.min.js` | SheetJS 0.20.3, the library that reads Excel files (Apache-2.0) |
| `functions/api/employees.js` | Cloudflare server code: stores the list and settings, checks the password |
| `local-server.py`, `start-local-server.bat` | Local test server for PC and phone |

### How names are matched

A report name matches an employee when it is (1) the same name, ignoring
case, spaces and punctuation, or (2) the same words in a different order, or
(3) a name that contains all the words of the employee's name, if only one
report name does. For example, "First Last" matches "FIRST MIDDLE LAST".
The employee table shows "in report as …" whenever the two names differ, so a
wrong match is easy to spot.
