# Security

What protects the site, its server and its visitors. To report a vulnerability, see
[SECURITY.md](../SECURITY.md).

- **Strict content security policy.** The page loads scripts, styles, fonts and images only from
  its own origin, plus the script of Cloudflare Web Analytics (cookieless page-view counts). This
  blocks injected scripts and any other third-party code. Pages can't be framed, send forms or
  hold plugins, and no other site keeps a hold of their window.
- **No analytics where a secret is.** A page opened by a sync chain's link doesn't load the
  analytics script. The secret leaves the address bar at once, but browsers go on telling every
  script of a page the address it was opened with. Only a link pasted into the address of a page
  that is open already meets the script there; it leaves the address bar at once too.
- **Escaped output.** Menu texts come from other websites and are always HTML-escaped by Go's
  templates, so a dish name can't inject markup.
- **No cookies, no readable settings on the server.** The page is the same for everyone; the
  language and all other settings are applied in the browser. There is nothing for the server to
  parse per visitor, and request headers are capped at 32 KB.
- **Searches and habits stay in the browser.** The search runs on the page, so nothing typed is sent
  anywhere. Which canteens someone usually opens is kept in the browser only, to sort them, and isn't
  part of a sync chain either.
- **Sync chains are encrypted and anonymous.** A visitor can keep their settings the same on
  their devices. The first device makes a random 256-bit secret, which the others get through a
  link (or its QR code) that has it after `#`, so it never reaches the server or Cloudflare. From
  it, each device derives (HKDF-SHA-256) the chain's 128-bit ID and the AES-256-GCM key its
  settings are encrypted with. `data/sync/` keeps only the encrypted settings under the ID, a
  counter of their changes, and the day of the last use: no devices, no addresses, nothing readable.
  The file system also notes when it last changed a chain's file. A chain unused for three months is
  deleted. Anyone with the ID could read the encrypted settings or overwrite them, but
  the ID is known only to the chain's devices. A new chain costs a puzzle (as usage reports do),
  at most 30 are made at once and then one every 5 seconds, a chain holds at most 12 KB and there
  are at most 20,000, so the disk can't be filled. Asking for chains that don't exist takes
  nothing from the limits that all chains share.
- **Waiting for changes is limited.** A device with the page in view keeps one request open, which
  the server answers when another device changes the chain. Such a request costs an open
  connection and no work. At most 500 wait at a time, and 10 of one chain, well below the
  connections the containers may have (16,384 each); a chain that doesn't exist can't be waited for,
  and making one costs a puzzle. A device refused asks again after a few seconds, then ever more
  rarely, up to every 5 minutes or so. One chain can be changed 30 times at once and then every
  2 seconds, and read or waited for 120 times and then twice a second, so it can't use up what all
  chains share. Who waits for which chain is known only in
  memory, while they wait.
- **Anonymous statistics only** (with `STATS=on`). `POST /api/stats` takes a report of at most
  1 KB with a fixed set of fields and values (anything else is refused), only from the site's
  own pages, and at most 10 a second overall. Counts (how often a week was opened since the last
  report, say) come in ranges; an error is named by its place in `app.js` alone, a part and a
  line the server checks against its own script, never by its message. A report says whether dishes are
  sorted by goals, never by which, as low salt, say, could hint at someone's health. Whether it comes
  from a phone or a computer is told by the shape of the screen, not by the browser's name. Each
  field, and the 10 minutes the report arrived in, is added to the day's totals on its own, never in
  combination; nothing else about the request is kept. Totals are kept for 90 days.
- **Made-up reports cost work.** Each report brings the solution of a puzzle from
  `GET /api/stats/challenge` (proof of work), which a phone solves in a background worker in
  about a second. Each puzzle counts once, for 10 minutes, and is signed with a key
  that only exists in memory. When reports come faster than twice the busiest 10 minutes of
  the past week, each new puzzle is twice as hard, up to 4 times the work. Phones never take
  a harder one, nor work on one for more than 10 seconds: an attack can cost some real reports,
  but can't keep phones busy. The puzzle is random and says nothing about the visitor.
- **No open photo proxy.** `/photos/` serves only photos of dishes on the menus, looked up by a
  hash. Anyone else's URLs, and paths that try to leave the cache folder, get a 404. Photos are
  downloaded only from ETH's and FOOD2050's image addresses, redirects included, so a broken
  or hostile source can't make the server call other addresses. A failed download is retried
  after 5 minutes at the earliest.
- **Size limits on photos.** A source's image may be at most 15 MB and 25 megapixels, and no side
  more than four times as long as the other. Its size is checked before decoding, so one
  oversized image can't exhaust the memory. At most four photos are downloaded at a time, each
  only once, and resizing at the same time may use at most the memory of three of the largest
  photos (counting the resizer's buffers), so photos arriving
  together can't either. An image that makes a decoder crash fails only that photo.
- **Admin page behind two locks.** Cloudflare Access asks for the login, and the server checks
  Access's signed token itself (RS256, audience, issuer and expiry, against the team's published
  keys), so a request that gets around Cloudflare is still refused. Without Access configured, the
  page doesn't exist. It is never cached and asks search engines not to index it.
- **Limited admin buttons.** All that `/admin` can fetch is menus and failed photos, only from the
  known sources. The buttons need the same login and work only from the page itself, so another
  website can't press them. One refresh runs at a time, and after everything was fetched three times
  in a row, the next is possible about every 3 minutes, so even a stolen login can't flood the
  sources. The only other buttons mark warnings and errors as seen, say what an unknown allergen
  name stands for, make, check and restore backups, one at a time, and restart the server (only its
  own container: it has no access to Docker). A test tries every address and button without a valid
  login. Requests without a login are logged at most once a minute.
- **No accounts, no personal data.** Nothing on the server can be changed from outside: refreshes
  run on the timer, when started on the admin page, or once when a photo on the menus turns out to
  be deleted at its source. Addresses that don't exist get the same small page (or line of text)
  each, which doesn't repeat the address, and no folder lists its files. Responses from the sources
  are size-limited, and so is the work that FOOD2050's page data, whose parts refer to each other,
  can cause. The logs leave out visitors' addresses and request headers, so nothing personal is
  stored; at most, the warning about a refused request to `/admin` names the algorithm or key its
  token claims to be signed with. The same goes for the saved warnings and errors (`data/logs/`) and
  for `data/monitor.json`: requests are counted by kind of route, status and duration only. Sync
  chains (`data/sync/`) are encrypted with keys only the visitor's devices have.
- **Encrypted backups.** What leaves the server at night is one file, encrypted with AES-256-GCM:
  the storage service sees only its name, which is the time, and its size. A changed or renamed
  file, or one made with another key, is refused, and a restore writes only the files a backup may
  hold, by their exact names. The key and the bucket's are in `.env`, never on the admin page or in
  the log. With a lock rule on the bucket (see [Backups](deploying.md#backups)), even someone who
  took over the server can't delete or change a backup for its first 30 days. A sync chain that was
  deleted can stay in the backups for up to a month longer.
- **Locked-down containers.** The image holds only the program (distroless, about 20 MB). Both
  containers run as unprivileged users on a read-only filesystem with a memory limit, without
  Linux capabilities (Caddy keeps only the one to listen on ports 80 and 443), and can't gain
  privileges.
- **Pinned dependencies.** Images are pinned by digest and CI actions by commit, so a changed
  upstream release can't slip in unnoticed.
- **Absolute links from configuration.** Link previews use `DOMAIN`, not the request's `Host`
  header.
- **HTTPS only.** Caddy redirects HTTP to HTTPS and sends HSTS, so browsers keep using HTTPS.
- **Real addresses only from the proxy.** Caddy trusts the visitor address in a PROXY header only
  from the proxy's fixed address (`172.31.250.2`), so another container can't fake one.
- **Timeouts.** The server limits how long reading and writing a request may take. This stops
  slow clients from holding connections open.

Keep the server and the images up to date. ETH's API is called with the client id that ethz.ch
itself uses. SV Group's website is read as the guest that it signs every visitor in as; the
access keys for that come from the website's own scripts at start and aren't stored here. It is
undocumented, so it may break: the log then says `reading portion weights from SV failed`, and
only the weights of new dishes are missing. FOOD2050 is read from its website, so if the site
changes, UZH menus stop updating while the tests still pass. Watch the logs for `FOOD2050 refresh
failed` and `FOOD2050 canteen has no dishes`, or `/healthz` for `stale` and `empty`.
