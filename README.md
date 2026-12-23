# Punch Out Time Panel

A one-page website that turns the access-control **IN REPORT** (.xlsx) into
`time.jpg` for the office display.
Live at **https://punchout.badiya.in** (GitHub Pages).

1. Open the site and choose the report. On a PC you can also drag it in.
2. Check the preview and click **Download** (it saves `time.jpg`).
3. Put `time.jpg` on the display.

## What it shows

- Everyone who punched in, in the report, sorted A–Z in two columns. A long
  list switches to three or four columns automatically.
- **Leave time = first punch-in + 8 hr 31 min, rounded UP to the next whole
  minute.** Leaving at the shown time therefore always gives a stay of at
  least 8 hr 31 min. Examples:
  - in 09:22:00 → 17:53, a stay of exactly 8:31:00
  - in 09:21:59 → 17:53, because 17:52 would be 59 seconds short
- The report lists two times for each punch: the turnstile time and the server
  time. They differ by a second or two, and the later one is used. This keeps the
  shown time safe whichever of the two the attendance system counts.
- The image is always exactly **1456 × 832 pixels**, the size the display accepts.
- A PC and a phone make the same image, because the font ships with the site
  (`docs/fonts/`).

## Privacy

- The report is read **inside the browser**. It is never uploaded anywhere and
  nothing is saved, so no names or times ever reach GitHub or any server.
- This repository contains only the website code: no reports, names or images.
  `.gitignore` blocks Excel files and images, so a report or `time.jpg` can't be
  committed by accident. Still, keep reports outside this folder.

## Test on this PC and your phone

1. Double-click `start-local-server.bat` (or run `python local-server.py`).
2. A black window opens and shows two addresses: one for this PC and one for
   your phone, e.g. `http://192.168.1.5:8080`. The phone must be on the same Wi-Fi.
3. Keep the window open while testing, and close it to stop.

If the phone can't open the page, the Wi-Fi may block devices from talking to
each other. Connect the PC to the phone's hotspot instead and use the new address.

## Put it on GitHub Pages (free)

1. On GitHub, create a new **public** repository, e.g. `punchout`, and push this folder:

   ```
   git remote add origin https://github.com/<your-username>/punchout.git
   git push -u origin main
   ```

2. In the repository go to **Settings → Pages**. Set *Source* to
   **Deploy from a branch**, *Branch* to **main**, and *folder* to **/docs**,
   then click **Save**.
3. Still on that page, check that *Custom domain* shows **punchout.badiya.in**.
   The `docs/CNAME` file sets it. If it is empty, enter it and click **Save**.
4. Wherever badiya.in's DNS is managed, add one record:

   | Type | Name | Value |
   |---|---|---|
   | CNAME | `punchout` | `<your-username>.github.io` |

5. When GitHub shows the domain as working (from a few minutes up to an hour),
   tick **Enforce HTTPS**.

After that, every `git push` updates the site within a minute or two.

**When you change `app.js` or `styles.css`**, also raise the `?v=` number on
them in `docs/index.html`, e.g. `app.js?v=3` → `app.js?v=4`. Browsers keep
these files for about 10 minutes. Without a new number, a browser can pair the
new page with the old cached script, and the page then fails with errors like
"Cannot set properties of null".

## Files

| Path | What it is |
|---|---|
| `docs/index.html`, `styles.css`, `app.js` | The website: reads the report, works out the times, draws the image |
| `docs/vendor/xlsx.full.min.js` | SheetJS 0.20.3, the library that reads Excel files (Apache-2.0) |
| `docs/fonts/` | Carlito Bold (same letter widths as Calibri), SIL Open Font License |
| `docs/CNAME`, `docs/.nojekyll` | GitHub Pages settings: custom domain, serve files as they are |
| `local-server.py`, `start-local-server.bat` | Local test server for PC and phone |
