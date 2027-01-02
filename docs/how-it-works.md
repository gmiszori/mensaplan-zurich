# How it works

```
                                          hourly and when canteens open
Browser ─► proxy ─► Caddy (HTTPS) ─► Mensaplan Zürich ◄──────────── ETH menu API
                                     (Go, one binary) ◄──────────── app.food2050.ch (UZH and other ZFV canteens)
                                            │         ◄──────────── sv-gastronomie.ch (weights of ETH's portions)
                                            └─ data/menus.json, data/photos/, data/monitor.json, data/logs/, data/sync/, data/archive/, data/allergens.json
```

1. **Fetching.** On every full hour and whenever a canteen opens for lunch or dinner, the program
   asks its sources for the current week and the two following ones. On start it does so only
   if the saved menus of some canteen are older than an hour. The footer's "last updated" is the
   time of the canteen that was last fetched the longest ago. ETH has a
   JSON API. FOOD2050 has no API, so the program reads the data its pages embed for the
   browser. If a source is down, the menus it delivered earlier stay. So do those that suddenly are
   missing in its answer (a canteen's lunch or dinner on FOOD2050, or a canteen at ETH), for three
   hours: after that, they count as cancelled.

   ETH has nutrition values per 100 g only. SV Group, which runs most of ETH's canteens, has the
   portions' weights on its website, so each refresh also reads those, with one request for all
   canteens. A weight is used only if canteen, day, meal and the dish's name match and the energy
   per 100 g is about the same. If SV can't be read, the weights known from before stay, and
   dishes without one show their values per 100 g. The admin page shows how many dishes have a
   weight, or why SV couldn't be read. Some prices are for 100 g, which a few canteens say only in
   a dish's text; `SoldByWeight` in `internal/menu/` finds those.
2. **Storing.** Menus live in memory and are saved to `data/menus.json` after every refresh. A
   few weeks of menus for ~35 canteens is well under a megabyte, so there is no database. If the
   file can't be read at start (cut short by a power cut, say), it is moved aside as
   `menus.json.broken-<time>` and the next refresh fills the store again. Past days stay in
   the store until their week is over (the week view of a canteen shows them), then go into
   `data/archive/` (one gzipped file per day, about 15 KB), which only the admin page shows. The archive
   keeps every day, for looking back later (about 5 MB a year). Read at start, it also tells
   which dishes a canteen served before: a dish it never did is marked "New", once the canteen's
   menus are known for eight weeks. And with the store, it tells which canteens usually serve
   lunch or dinner on a weekday (that weekday in the last four weeks, or ahead): only those are
   listed under "No lunch" or "No dinner" when they don't.
3. **Showing.** The server renders the HTML from the stored menus, the same for every visitor,
   with every text in English and German. It uses a page again for up to a minute, as long as the
   menus stay the same, and compresses it only once (`rendered.go`, `gzip.go`); only the link
   preview differs when a link names a dish. In the browser, `boot.js` sets the
   language (the saved one, else the browser's) and theme before anything is drawn. `app.js` then
   applies the other settings (prices, filters, favourites, starred dishes) while placeholder
   cards show, filters instantly as you type or change settings, and animates opening dishes. The
   day picker shows days on which nothing matches the filters paler, and a search lists the
   matches of the coming days below the day's own; both know what the days serve from the pages
   `sw.js` saved in the browser (and fetch a day it hasn't saved).

   The search understands more than the letters typed, all in the browser. `words.js` lists what means
   the same on the menus in both languages ("noodles" finds penne, "tomato" also pizza) and what asks for
   a value, little or much of it: `search.js` answers "light with a lot of protein", "low fat" or "under
   8 francs" from the nutrition values and prices, and corrects typing errors. "Low", "high" and "light"
   compare a dish with the others of that meal: the best third fits, or with two wishes those in the
   better half for both. A line above the menus says how such a search was understood. It never
   guesses what a dish does not contain: "without nuts" finds nothing and leads to the allergen filter.
   Only nutrition values are known, so "no sugar" shows the dishes with the least. Of two wishes
   or prices that contradict each other ("high fat low fat"), the last typed counts. A day or a meal in
   the search ("pizza tomorrow") looks only there, and so does "this week", "next week" or "weekend";
   "open now" finds what canteens open now serve. Canteens are also found by what people call them
   ("polymensa", "eth zentrum"), and an emoji counts as its word. The empty search bar shows what can be searched
   for, another example each time it opens (`hint.js`).

   The top bar goes out of the screen and back with the scrolling. The browser moves it on its own
   (sticky positioning in `app.css`); `topbar.js` only says where it stands when the scrolling
   turns or stops. The sticky boxes themselves are invisible, and the bar shows inside them:
   Safari on iPhones covers the page behind the clock and its address bar with one colour once a
   visible sticky element as wide as the window touches the edge there, and keeps it covered.
4. **Photos.** The first request for a photo downloads the original once. It saves a 168 px
   thumbnail and an 828 px wide version in `data/photos/`. Photos of dishes that are no longer
   on any menu are deleted after each refresh. In the background, one photo at a time, each is
   also drawn as ASCII art for the hidden Informatiker mode; on start, those that have no drawing
   yet. When a FOOD2050 canteen has deleted a photo (404), usually to replace it, its menus are
   fetched again right away to find the new one, once per deleted photo.
5. **Another day.** The day's page replaces the menus in place (`app/switching.js`). On a phone, the
   canteens of the first two screens show first and those below right after, as laying out all of them
   at once would freeze a slow phone for seconds.
6. **Offline and updates.** `sw.js`, the service worker, saves every offered day's page with its
   photos in the browser, and opens them from there when the server doesn't answer in time. After
   an update of the site, the new version comes when the site is opened, or once the visitor
   returns to it after a while, never while they are using it. New menus, though, come into an open
   page, which asks for the days' hashes every minute.
7. **The order of the canteens.** Favourites first, then, today, the open ones. After that,
   `app/habits.js` puts those first whose dishes the visitor usually opens on that weekday. What it
   learns stays in the browser. Sorted by distance, the nearest come first instead, and among
   favourites those with more starred dishes come before the usual ones.

   The first dish opened of a canteen's menu gives it a point for that weekday and meal, each further
   one a tenth, up to five dishes. A menu of a coming day gives half, a canteen further down up to half
   more. Points of the same weekday and meal count three times, those of the same meal on other days
   once, all others 0.3 times. They halve every 30 days, so a new habit takes over, and a canteen
   counts only once it was opened on two days.
8. **The order of a canteen's dishes.** Within the budget first, then starred ones, then by up to
   two goals from the settings, such as high protein and a low price (`app/goals.js`). For each goal
   a dish gets the number of the day's dishes it beats; the first goal counts three times, the second
   twice. Dishes under 300 kcal come after the others, and those without the values last. The goals
   sync between devices; the usage reports say whether there are any, never which.

| Directory | What |
|-----------|------|
| `main.go` | Starts everything: the refresher in the background and the web server. |
| `internal/catalog/` | The list of canteens (`canteens.json`): name, campus, address and where each menu comes from. **Add or fix a canteen here.** |
| `internal/menu/` | The data model (day, meal, dish), the store that saves `data/menus.json`, and clean-up of allergen names and ALL-CAPS names. Allergen names it doesn't know are kept in `data/allergens.json` (`allergens.go`): the admin page lists them under Menus, to say whether each is another word for an allergen, a new one or none. Until then, the dish only says "more allergens". |
| `internal/eth/` | Reads ETH's weekly menu plans in English and German. |
| `internal/sv/` | Reads the weights of the portions at ETH's canteens from SV Group's website, as a guest like every visitor there. `sv` in `canteens.json` has the ids. |
| `internal/food2050/` | Reads FOOD2050 weekly pages and dish pages (prices, photo, nutrition values) by decoding the Next.js data in them. |
| `internal/refresh/` | Asks all three sources on a timer and writes into the store. |
| `internal/archive/` | Keeps the menus of past days in `data/archive/`, shown only on the admin page, never deleted. Knows when each canteen first served each dish, for the "New" mark, and which meals it served on each day. |
| `internal/photos/` | Downloads, resizes and caches dish photos. It serves only photos of dishes on the menus. |
| `internal/ascii/` | Draws the photos as ASCII art, for the hidden Informatiker mode. |
| `internal/monitor/` | Counts requests (by kind of route, status and duration), memory and CPU per minute for 7 days, and daily totals for 90 days, saved in `data/monitor.json`. Keeps the latest warnings and errors in memory, and those of the last 30 days in `data/logs/`. Nothing about visitors. |
| `internal/stats/` | Receives the anonymous usage reports (`POST /api/stats`) and checks them against the fixed list of fields. |
| `internal/puzzle/` | The puzzles (proof of work) a browser solves before a usage report counts or a sync chain is created. |
| `internal/chains/` | Keeps the sync chains in `data/sync/`: each one's encrypted settings, which the server can't read, deleted after three months unused. |
| `internal/backup/` | Every night, puts the archive, the statistics, the sync chains, the allergen names and the menus into one encrypted file, saves it in a bucket outside the server, and opens it again as a check. Restores one when asked to on the admin page (see [Backups](deploying.md#backups)). |
| `internal/admin/` | The admin page (`/admin`): the check of the Cloudflare Access token, the page in the site's design, its buttons that fetch menus and photos again (`manage.go`), the data its charts and rows of refreshes are drawn from (`/admin/data.json`), the saved menus (`saved.go`) and the backups (`backups.go`). `app/` holds the parts of its `admin.js`. |
| `internal/web/` | The web server: routes, all texts in English and German, the page templates, the changelog (`changelog.json`, see [Versions](deploying.md#versions)), and `static/` (CSS, fonts, icons, the service worker). `app/` holds the parts of `app.js`, a file per topic; `code.go` lists them in the order they are joined. The CSS and JavaScript are served without their comments, the JavaScript also without its indentation, so no string in it may go over several lines (a test checks). |
| `internal/script/` | Joins the parts of `app.js` and `admin.js`. |
| `test/browser/` | Browser tests of `app.js` and `sw.js` in Chrome and WebKit, with Playwright, and the test site they run against. |
| `docs/` | These documents; the demo GIF; `og-image.html`, the source of the image shown when a link to the site is shared; and `launch-image.html`, the source of the images an iPhone shows while the app added to the home screen starts (`npm run launch-images` in `test/browser`). |

## Routes

| Route | What |
|-------|------|
| `GET /` | The page. `?day=YYYY-MM-DD` and `?meal=lunch` or `dinner` choose what it shows; without them, today and the meal that is next. A past day moves on to today. |
| `GET /?day=tomorrow` | A shortcut of the app on the home screen (`manifest.json`): moves on to the next day with menus. Offline, `sw.js` opens the next saved day. |
| `GET /?day=...&meal=...&dish=<id>` | A link to a dish. Shared in a message, it shows that dish: its name, canteen, day, price and photo (`&lang=de` in German). Once that day has passed, it moves on to today with `&was=` that day, and the page says so. |
| `GET /?day=...&past=1` | A past day of this week, for a canteen's week view. The days ahead it fetches like any page. |
| `GET /photos/<key>.jpg`, `/photos/<key>-large3.jpg` | A dish's photo, small and large. |
| `GET /photos/<key>-ascii2.png`, `/photos/<key>-ascii2-large.png` | The same photo drawn as ASCII art, for the Informatiker mode. |
| `GET /api/days` | A short hash of each offered day's page, which changes whenever its menus or photos do. The offline copies use it to see with one small request which saved days are current. |
| `GET /offline` | What `sw.js` saves to show when the site opens offline with no saved day left. |
| `POST /api/sync/pull`, `/api/sync/push`, `/api/sync/wait` | Sync chains, see below. A new one needs the puzzle of `GET /api/sync/challenge`. |
| `POST /api/stats` | Receives the daily usage report (with `STATS=on`), with the solution of the puzzle that `GET /api/stats/challenge` set (see [Security](security.md)). |
| `GET /healthz` | For health checks, see below. |
| `/admin` | The operator's page, see below. |

Any other address gets a page that leads to the menus (`notfound.html`), or one line of text if a
script asks.

**Sync chains.** `pull` and `push` fetch and change a chain's encrypted settings. A push names the
version it changes, and gets the current one back when another device was quicker (`409`). `wait`
tells a device of a change the moment another makes it: it names the version the device has, and is
answered once there is another, or after 50 seconds with `204`, upon which the device asks again.
Devices ask only while the page is in view.

**Health.** `/healthz` answers while the server runs (Docker's health check uses it) and shows the
running version. `stale` lists the sources that haven't refreshed for 6 hours. `empty` lists the
FOOD2050 menu pages that loaded without any dishes in three refreshes in a row (`canteen/meal`, e.g.
`uzh-obere-mensa/lunch`): such a menu has most likely moved to a new address. Waiting for three
refreshes (one to three hours) skips the few minutes in which FOOD2050 sometimes answers with empty
weeks. The route is public, so an outside uptime monitor can watch it too, and alert when it doesn't
contain `"stale": []` (or `"empty": []`).

**Admin page.** `/admin` is behind a login (see [Admin page](deploying.md#admin-page)), updates itself
every minute and has six parts:

- **Overview**: what needs a look, or that all is fine; the headline numbers with what led up to them;
  the browsers per day and this week, the latest refreshes, and the requests of the last 24 hours.
  A click on a number or chart leads to its bigger version in the other parts.
  *Acknowledge*, there and above the list under Server, marks the warnings and errors up to now as
  seen: the red mark goes away, unless something fails right now or a new error comes. Menu pages
  without dishes, as over the holidays, stay acknowledged until they have some again.
- **Visitors**: the anonymous usage statistics. Browsers and requests for up to 90 days, the weekdays
  of this week and the 3 before against their average, the number of sync chains, and where in the site's script errors happened.
- **Features**: the settings and features in use, from the same statistics: a chart for each, with its
  share per day.
- **Menus**: how each source did in the refreshes of the last 7 days, what each refresh did
  (pointing at one shows it, a click keeps it shown), and the photos whose download fails, and why.
  Buttons fetch the menus of one canteen, all that failed or everything again at once, and those
  photos: one refresh at a time, and only so many in a row. Below, the allergen names the site
  doesn't know, each with what it stands for.
- **Data**: the saved menus, those the site shows and those of the archive, by day or as a list of
  all dishes that can be searched, with the days each was served (`/admin/saved.json`); what else
  the data directory holds; and the backups, to make, check and restore them.
- **Server**: the latest warnings and errors (10 lines, and 10 more with each *Show more*), the load
  (requests, server errors, page time, memory and CPU, for up to 7 days), the storage the data
  directory takes, totals per day, and a button that restarts the server.
