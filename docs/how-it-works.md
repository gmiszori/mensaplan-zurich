# How it works

```
                                          hourly and when canteens open
Browser ─► proxy ─► Caddy (HTTPS) ─► Mensaplan Zürich ◄──────────── ETH menu API
                                     (Go, one binary) ◄──────────── app.food2050.ch (UZH and other ZFV canteens)
                                            │         ◄──────────── sv-gastronomie.ch (weights of ETH's portions)
                                            └─ data/menus.json, data/photos/, data/monitor.json, data/logs/, data/sync/, data/archive/
```

1. **Fetching.** On start, on every full hour and whenever a canteen opens for lunch or dinner,
   the program asks both sources for the current week and the two following ones. ETH has a
   JSON API. FOOD2050 has no API, so the program reads the data its pages embed for the
   browser. If a source is down, the menus it delivered earlier stay.

   ETH has nutrition values per 100 g only. SV Group, which runs most of ETH's canteens, has the
   portions' weights on its website, so each refresh also reads those, with one request for all
   canteens. A weight is used only if canteen, day, meal and the dish's name match and the energy
   per 100 g is about the same. If SV can't be read, the weights known from before stay, and
   dishes without one show their values per 100 g. The admin page shows how many dishes have a
   weight, or why SV couldn't be read.
2. **Storing.** Menus live in memory and are saved to `data/menus.json` after every refresh. A
   few weeks of menus for ~35 canteens is well under a megabyte, so there is no database. If the
   file can't be read at start (cut short by a power cut, say), it is moved aside as
   `menus.json.broken-<time>` and the next refresh fills the store again. Past days stay in
   the store until their week is over (the week view of a canteen shows them), then go into
   `data/archive/` (one gzipped file per day, about 15 KB), which nothing serves. The archive
   keeps every day, for looking back later (about 5 MB a year). Read at start, it also tells
   which dishes a canteen served before: a dish it never did is marked "New", once the canteen's
   menus are known for eight weeks. And with the store, it tells which canteens usually serve
   lunch or dinner on a weekday (that weekday in the last four weeks, or ahead): only those are
   listed under "No lunch" or "No dinner" when they don't.
3. **Showing.** The server renders the HTML from the stored menus, the same for every visitor,
   with every text in English and German. It uses a page again for up to a minute, as long as the
   menus stay the same (`rendered.go`). In the browser, `boot.js` sets the
   language (the saved one, else the browser's) and theme before anything is drawn. `app.js` then applies the other settings
   (prices, filters, favourites, starred dishes) while placeholder cards show, filters
   instantly as you type or change settings, and animates opening dishes. The day picker shows
   days on which nothing matches the filters paler, and a search lists the matches of the coming
   days below the day's own; both know what the days serve from the pages `sw.js` saved in the
   browser (and fetch a day it hasn't saved).
4. **Photos.** The first request for a photo downloads the original once. It saves a 168 px
   thumbnail and an 828 px wide version in `data/photos/`. Photos of dishes that are no longer
   on any menu are deleted after each refresh. In the background, one photo at a time, each is
   also drawn as ASCII art for the hidden Informatiker mode; on start, those that have no drawing
   yet. When a FOOD2050 canteen has deleted a photo (404),
   usually to replace it, its menus are fetched again right away to find the new one, once per
   deleted photo.

| Directory | What |
|-----------|------|
| `main.go` | Starts everything: the refresher in the background and the web server. |
| `internal/catalog/` | The list of canteens (`canteens.json`): name, campus, address and where each menu comes from. **Add or fix a canteen here.** |
| `internal/menu/` | The data model (day, meal, dish), the store that saves `data/menus.json`, and clean-up of allergen names and ALL-CAPS names. |
| `internal/eth/` | Reads ETH's weekly menu plans in English and German. |
| `internal/sv/` | Reads the weights of the portions at ETH's canteens from SV Group's website, as a guest like every visitor there. `sv` in `canteens.json` has the ids. |
| `internal/food2050/` | Reads FOOD2050 weekly pages and dish pages (prices, photo, nutrition values) by decoding the Next.js data in them. |
| `internal/refresh/` | Runs both sources on a timer and writes into the store. |
| `internal/archive/` | Keeps the menus of past days in `data/archive/`, never served, never deleted. Knows when each canteen first served each dish, for the "New" mark, and which meals it served on each day. |
| `internal/photos/` | Downloads, resizes and caches dish photos. It serves only photos of dishes on the menus. |
| `internal/monitor/` | Counts requests (by kind of route, status and duration), memory and CPU per minute for 7 days, and daily totals for 90 days, saved in `data/monitor.json`. Keeps the latest warnings and errors in memory, and those of the last 30 days in `data/logs/`. Nothing about visitors. |
| `internal/stats/` | Receives the anonymous usage reports (`POST /api/stats`) and checks them against the fixed list of fields. |
| `internal/puzzle/` | The puzzles (proof of work) a browser solves before a usage report counts or a sync chain is created. |
| `internal/chains/` | Keeps the sync chains in `data/sync/`: each one's encrypted settings, which the server can't read, deleted after six months unused. |
| `internal/admin/` | The admin page (`/admin`): the check of the Cloudflare Access token, the page in the site's design, its buttons that fetch menus and photos again (`manage.go`), and its charts (from `/admin/data.json`), which zoom and scroll. `app/` holds the parts of its `admin.js`. |
| `internal/web/` | The web server: routes, all texts in English and German, the page template, the changelog (`changelog.json`, see [Versions](deploying.md#versions)), and `static/` (CSS, fonts, icons, the service worker). `app/` holds the parts of `app.js`, a file per topic; `code.go` lists them in the order they are joined. The CSS and JavaScript are served without their comments. |
| `internal/script/` | Joins the parts of `app.js` and `admin.js`. |
| `test/browser/` | Browser tests of `app.js` and `sw.js` in Chrome and WebKit, with Playwright, and the test site they run against. |
| `docs/` | These documents; the demo GIF; `og-image.html`, the source of the image shown when a link to the site is shared; and `launch-image.html`, the source of the images an iPhone shows while the app added to the home screen starts (`npm run launch-images` in `test/browser`). |

## Routes

`/` is the page (`?day=YYYY-MM-DD&meal=lunch|dinner`).
`/photos/<key>.jpg` and `/photos/<key>-large3.jpg` serve photos. `/api/days` lists a short hash
of each offered day's page, which changes whenever its menus (or photos) do; the offline copies
use it to see with one small request which saved days are current. `/healthz` answers while the
server runs (Docker's health check uses it), shows the running version and lists sources that haven't refreshed for 6 hours
as `stale`. It also lists FOOD2050 menu pages that have loaded without any dishes in three
refreshes in a row as `empty` (`canteen/meal`, e.g. `uzh-obere-mensa/lunch`): such a menu has
most likely moved to a new address. Waiting for three refreshes (one to three hours) skips the
few minutes in which FOOD2050 sometimes answers with empty weeks. It is public, so an outside uptime monitor can watch it too, and alert
when it doesn't contain `"stale": []` (or `"empty": []`).

`/admin` is the operator's page, behind a login (see [Admin page](deploying.md#admin-page)): the server's
load (requests, server errors, page time, memory and CPU over 24 hours or 7 days), the storage
the data directory takes per day (by what is in it, and the space left on the disk), the refreshes
of the last 7 days with every menu page's result, photos whose download fails and why, totals per day for
90 days, the anonymous usage statistics (with the browsers of yesterday, of this week and on average per weekday, and where in the site's script errors happened in browsers), the number of sync chains and how many were opened each day (once there are any), and the latest warnings and errors. *Acknowledge* marks those up to now as seen: *Health* is then green again, unless something fails right now or a new error comes. The page updates itself every minute. Under *Manage*, buttons fetch the menus of one canteen,
all that failed or everything again at once, and photos whose download failed (one refresh at
a time, and only so many in a row). With `STATS=on`,
`POST /api/stats` receives the page's daily usage report, with the solution of the puzzle that
`GET /api/stats/challenge` set (see [Security](security.md)).

`/?day=tomorrow`, a shortcut of the app on the home screen (`manifest.json`), moves on to the next
day with menus; offline, `sw.js` opens the next saved day.

A canteen's week view fetches the days of the week ahead like any page, and those of this week
that have passed with `/?day=...&past=1` (only those; any other past day moves on to today).

`POST /api/sync/pull` and `POST /api/sync/push` fetch and change a sync chain's encrypted
settings; a push names the version it changes, and gets the current one back when another device
was quicker (`409`). `POST /api/sync/wait` tells a device of a change the moment another makes it:
it names the version the device has, and is answered once there is another, or after 50 seconds
with `204`, upon which the device asks again. Devices ask it only while the page is in view. Creating a chain needs the puzzle of `GET /api/sync/challenge`. A link to a
dish, `/?day=...&meal=...&dish=<id>`, shows that dish when shared in a message (its name, canteen,
day, price and photo; `&lang=de` in German).
