# Deploying

Everything runs in Docker on one server, behind the shared
[webserver-proxy](https://github.com/gmiszori/webserver-proxy). The proxy owns ports 80 and 443
and passes this domain's traffic to Caddy without decrypting it. Caddy gets and renews the HTTPS
certificate by itself and passes requests on to Mensaplan Zürich. Neither is reachable from outside
except through the proxy.

1. Point the domain's DNS A (and AAAA) record at the server.
2. Open inbound TCP 80 and 443, and make sure the proxy is running with `MENSA_DOMAIN` set to
   your domain.
3. On the server:
   ```bash
   git clone https://github.com/gmiszori/mensaplan-zurich && cd mensaplan-zurich
   cp .env.example .env   # set DOMAIN
   docker compose run --rm --no-deps --user root --cap-add CHOWN --cap-add DAC_READ_SEARCH --entrypoint chown caddy -R 10003:10003 /data /config
   docker compose up --build -d
   ```
   The third command is needed only once: Caddy runs as user 10003, and its certificate volumes have
   to belong to it.
4. With Cloudflare in front, turn on Authenticated Origin Pulls. Without it, the server answers
   anyone who knows its address, past Cloudflare. With it, Caddy accepts only connections that
   present the certificate Cloudflare sends for this zone, issued by the CA in
   `origin-pull-ca.pem` (for your own copy, put your CA's certificate there). First turn it on in
   Cloudflare, as `docs/authenticated-origin-pulls.md` in the
   [webserver-proxy](https://github.com/gmiszori/webserver-proxy) describes, and only then set
   `ORIGIN_PULL=on` in `.env` and run `docker compose up -d`: the other way round, nobody can open
   the site. Check: `curl -i --resolve <DOMAIN>:443:<the server's address> https://<DOMAIN>` now
   fails with a TLS error (`certificate required`), and the site still opens in a browser.

## Updating

```bash
git pull
docker compose up --build -d
docker compose exec -T caddy caddy reload --adapter caddyfile --config - < Caddyfile
```

Not between 10:45 and 13:30, when people look for their lunch. While Mensaplan Zürich restarts,
Caddy tries again for up to 10 seconds, so visitors wait a moment instead of seeing an error.

The last command is for a changed `Caddyfile`, which `up` alone doesn't pick up: it is mounted as a
single file, and the running container keeps the old one when git replaces it. The reload drops no
request, and a `Caddyfile` with an error is refused while the old one stays in use. After a change
of `origin-pull-ca.pem`, mounted the same way, run `docker compose restart caddy` instead: the site
is then away for up to 10 seconds.

Menus and photos live in the `data` volume and certificates in `caddy_data`, so restarts and updates
lose nothing.

All images are pinned by digest: Caddy in `docker-compose.yml`, Go and the runtime image in the
`Dockerfile`. To update one, change its tag and digest there
(`docker buildx imagetools inspect <image>` shows the digest).

To go back to an earlier version, check out its tag and run the same two commands:

```bash
git checkout v2.0.5
docker compose up --build -d
docker compose exec -T caddy caddy reload --adapter caddyfile --config - < Caddyfile
```

The saved data stays: in a test, 2.0.5 opened what 2.1.0 had written. Before the next update, go back
to the latest code with `git checkout main`.

## Backups

Most of the `data` volume can't be had again once the server is gone: the menus of past days, the
statistics, the sync chains and what the allergen names stand for. Every night at 3:30 they can be
saved outside the server, in a bucket of any storage service that speaks Amazon's S3 protocol. Each
backup is opened as a check and encrypted before it leaves the server, then downloaded again to see
that it arrived whole. It is kept for 31 days. Photos aren't in it, as they come back by themselves.

With Cloudflare R2 (free up to 10 GB; a backup takes a few MB):

1. In the Cloudflare dashboard, turn on R2 and create a bucket, in the EU jurisdiction if the data
   should stay there.
2. Under R2, *Manage API tokens*, create one with *Object Read & Write* for only that bucket.
3. Make the key for the encryption with `openssl rand -hex 32`. **Keep a copy of it away from the
   server**, for example in a password manager: without it, no backup can be opened.
4. Fill in the four `BACKUP_` settings in `.env` and run `docker compose up -d`.
5. On the admin page, under Data, press *Back up now*: after a few seconds, it lists the backup and
   says what it holds.

**Lock the bucket**, in its settings under *Bucket lock rules*: a rule for all files, 30 days. Someone
who got into the server would have the token as well. The rule has Cloudflare refuse to delete or
overwrite a backup for 30 days, whoever asks, and this token can't change the rule: that takes a
login to Cloudflare or a token that may edit the bucket's settings (*Admin Read & Write*), so never
put one of those on the server. With every backup, the server tries whether it could delete one. If
so, the admin page's overview says that they aren't locked.

If a backup fails, it is tried again every hour, and the admin page's overview says so, also when the
newest is more than two days old.

### Restoring

On the admin page, under Data, *Check* downloads a backup and opens everything in it without
changing anything; *Restore* asks first (slide to the end), does the same and then restarts the
server with it, which takes a few seconds.

- The statistics and the allergen names are then as in the backup. Those from before are kept in
  `before-restore` in the `data` volume until the next restore.
- Menus of past days and sync chains come back where they are missing or damaged. Those on the server
  stay, as they are the same or newer. Each device of a chain keeps its settings as well, and adds
  what changed since the backup when it next opens the site.

After losing the server, set up a new one as above, with the same four settings (so keep a copy of
`.env` too), open the admin page and restore the newest backup from before the loss. Do that right
away: a device that opens the site before finds its sync chain gone and leaves it (it keeps its
settings).

## Versions

The running version is in the file `VERSION` (e.g. `1.0.0`). `/healthz` and the start-up log
show it. To release, raise it in a pull request. Once that is merged, update your `main`, tag its
commit with the same number and push the tag (only the repository's owner can push `v*` tags):

```bash
git tag v1.0.0
```

```bash
git push origin v1.0.0
```

The Release workflow then creates the GitHub Release, listing the commits since the previous
tag. It first waits for CI to pass on that commit, and fails if CI did, or if the tag and
`VERSION` differ.

What a release brings for visitors is in `internal/web/changelog.json`, newest first, in English
and German: `features` are what is new, `fixes` the problems of released versions that it fixes.
A problem that was never released (in one of the version's own new features, say) is no fix:
visitors never saw it, so it gets no entry. A feature marked `"highlight": true` is one visitors
wouldn't find on their own, like a gesture or a setting (a calendar reaching further ahead shows
itself). A big release (2.1.0) also has a `title` of a few words; the small ones after it (2.1.1)
are listed under it, without a title or date. Write a change's entries under the next version, the
one `VERSION` will be raised to: the site lists only the releases up to its own version, so they show
once `VERSION` reaches it. A big release's `date` is the day it goes live. If it replaces something an
earlier release highlighted, take the `highlight` off there: visitors who skipped that version would
otherwise be told of something that is gone.
After the update, a visitor who opens the site is shown the highlights since their last visit in
a window, once (they can turn it off in the settings), and the settings list every release. `go
test` checks the file.

Deploys keep what visitors and the server saved, so new code must read what old code wrote.
Visitors' settings carry a format version (`v` in localStorage), and `app.js` converts older
settings step by step (`MIGRATIONS`) instead of resetting them. `data/menus.json` does the same
with its `version` field and the `migrations` in `internal/menu/store.go`. Both keep data from
newer code as it is, so rolling back is safe too.

Behind Cloudflare, the page can be answered from Cloudflare's copy, up to a minute old (it
sends `CDN-Cache-Control: max-age=60`). Cloudflare only keeps HTML pages when a Cache Rule says
so: for requests with URI path equal to `/`, set *Eligible for cache*, Edge TTL *Use cache-control
header if present*, and Browser TTL *Respect origin*, so browsers keep asking again.

Logs: `docker compose logs -f`. Caddy writes one line per request, without the visitor's
address or any header. Docker keeps at most 30 MB of logs per container, and deletes them
when an update replaces the container. The warnings and errors of Mensaplan Zürich itself are
therefore also saved in the `data` volume for 30 days, in a file per day (`logs/2026-12-17.jsonl`,
one JSON object per line). To copy them out:

```bash
docker compose cp mensaplan:/data/logs ./logs
```

To try the production setup locally, start the proxy first with `PUBLIC_BIND_IP=127.0.0.1` and
`MENSA_DOMAIN=localhost` in its `.env`. Without a `.env` here, Caddy then serves https://localhost
with a local certificate.

With `STATS=on`, a release that adds something to the usage report needs the privacy policy updated
before it goes live.

## Configuration (`.env`)

| Variable | Default | |
|----------|---------|--|
| `DOMAIN` | `localhost` | The domain Caddy serves and gets the certificate for. Must match `MENSA_DOMAIN` in the proxy. |
| `ORIGIN_PULL` | `off` | `on`: accept only connections that present the client certificate Cloudflare sends for this zone (Authenticated Origin Pulls). Turn it on only after it is enabled in Cloudflare. |
| `STATS` | `off` | `on`: the page sends its anonymous daily usage report, and the settings offer to turn it off. Turn it on once the privacy policy describes it. |
| `BACKUP_BUCKET`, `BACKUP_ACCESS_KEY_ID`, `BACKUP_SECRET_ACCESS_KEY`, `BACKUP_ENCRYPTION_KEY` | (none) | Where the nightly backups go and what they are encrypted with, see [Backups](#backups). Without all four, there are none. |
| `CF_ACCESS_TEAM`, `CF_ACCESS_AUD` | (none) | The Cloudflare Access team and the AUD tag of the application guarding `/admin`. Without both, there is no admin page. |

## Admin page

`/admin` sits behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-apps/)
(free for up to 50 users). Cloudflare asks for the login. The server also checks the token
Cloudflare adds to each request it lets through, so `/admin` stays closed to anything that
reaches the server another way.

1. In Cloudflare Zero Trust, add a *self-hosted* application for `<DOMAIN>/admin` (the path
   covers `/admin/...` too). Give it a policy that allows only your email address, logging in
   by one-time code or GitHub.
2. Copy the application's *Application Audience (AUD) tag*, and your team name (Zero Trust →
   Settings → Custom pages: `<team>.cloudflareaccess.com`).
3. Set `CF_ACCESS_TEAM` and `CF_ACCESS_AUD` in `.env` and run `docker compose up -d`. The log
   says `admin page on, behind Cloudflare Access`.
4. Check: `curl -i https://<DOMAIN>/admin` is redirected to the Cloudflare login, and the page
   opens in a browser after logging in.

For local development, `ADMIN_DEV=1 ADDR=127.0.0.1:8080 go run .` serves `/admin` without a login.
That works only while `DOMAIN` is unset or `localhost`. Without `ADDR`, others on the same network
could open it too.
