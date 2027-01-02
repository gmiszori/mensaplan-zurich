// Package web serves the Mensaplan Zürich website: one HTML page rendered from the current menus
// (and used again for up to a minute, see rendered.go), plus its CSS, JavaScript, fonts and dish photos.
package web

import (
	"bytes"
	"embed"
	"encoding/json"
	"html"
	"html/template"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/photos"
)

//go:embed templates static app
var files embed.FS

// Server holds what the handlers need.
type Server struct {
	Catalog *catalog.Catalog
	Store   *menu.Store
	// Allergens, if set, knows what the sources' other allergen names stand for.
	Allergens *menu.AllergenNames
	Photos    http.Handler
	Zone      *time.Location
	Log       *slog.Logger
	// StaleAfter is how old a source's last successful refresh may be before /healthz lists
	// it as stale.
	StaleAfter time.Duration
	// Domain is the public domain (e.g. "mensa.miszori.dev") for absolute links in link
	// previews. Empty or "localhost": the address of the request is used.
	Domain string
	// Release is the version from the VERSION file, e.g. "1.0.0", shown by /healthz.
	Release string
	// Admin, if set, serves /admin and /admin/... (see package admin).
	Admin http.Handler
	// Stats, if set, receives the anonymous usage reports at POST /api/stats (see package
	// stats). Only then does the page send them and offer the setting to turn them off.
	Stats http.Handler
	// History, if set, knows what each canteen served before the store's days
	// (archive.Archive): the page marks the dishes a canteen serves for the first time, and
	// lists the canteens that usually serve a meal on that weekday (see usualMeals).
	History interface {
		Since(canteen string) string
		FirstServed(canteen, key string) string
		Served(canteen, date string) archive.Meals
	}
	// Sync, if set, keeps the sync chains at /api/sync/... (see package chains). Only then does
	// the page offer to sync settings across devices.
	Sync http.Handler

	page    *template.Template
	version string        // changes whenever a static file changes; see staticVersion
	launch  []launchImage // see launchImages
	changes []release     // changelog.json, see changelog.go

	pages  rendered   // the pages made in the last minute, see there
	making sync.Mutex // held while a page is made that isn't kept, see home

	days struct { // the last answer of dayHashes, see there
		sync.Mutex
		today   string
		changes uint64
		hashes  map[string]string
	}
}

// Handler returns the router with all routes.
func (s *Server) Handler() http.Handler {
	s.page = template.Must(template.New("page.html").Funcs(template.FuncMap{
		"price": formatPrice,
		// The feedback address, kept from Cloudflare's Email Obfuscation: for an address, it adds
		// a script to the end of the page that the page waits for, and offline the iPhone keeps
		// that request waiting, so app.js never ran. Cloudflare leaves out what is between these
		// comments, which html/template would otherwise remove.
		"email": func(address string) template.HTML {
			a := html.EscapeString(address)
			return template.HTML(`<!--email_off--><a href="mailto:` + a + `">` + a + `</a><!--/email_off-->`)
		},
		// The address of a dish's large photo, by its key.
		"largePhoto": func(key string) string { return "/photos/" + key + photos.LargeSuffix + ".jpg" },
	}).ParseFS(files, "templates/page.html", "templates/preview.html"))

	changes, err := readChangelog(changelogJSON)
	if err != nil {
		panic(err) // TestChangelog keeps it valid
	}
	s.changes = changes
	static, _ := fs.Sub(files, "static")
	s.version = staticVersion(static)
	s.launch = launchImages(static)
	missing := s.notFoundPage()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.home)
	mux.Handle("GET /static/", http.StripPrefix("/static/", s.cacheStatic(serveStatic(static))))
	// Browsers, bookmarks and link previews ask for /favicon.ico on their own.
	mux.Handle("GET /favicon.ico", s.cacheStatic(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, static, "favicon.ico")
	})))
	// The service worker (offline copies of the menus) must come from the root to act on
	// every page. Browsers check it for a new version on each visit.
	mux.Handle("GET /sw.js", s.tagged(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		serveCode(w, r, "sw.js")
	})))
	mux.Handle("GET /photos/{file}", s.Photos)
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/days", s.dayHashes)
	if s.Stats != nil {
		mux.Handle("GET /api/stats/challenge", s.Stats) // the puzzle a report solves first
		mux.Handle("POST /api/stats", s.Stats)
	}
	if s.Sync != nil {
		mux.Handle("GET /api/sync/challenge", s.Sync) // the puzzle a new chain costs
		mux.Handle("POST /api/sync/pull", s.Sync)
		mux.Handle("POST /api/sync/push", s.Sync)
		mux.Handle("POST /api/sync/wait", s.Sync) // answered when another device changes the chain
	}
	if s.Admin != nil {
		mux.Handle("GET /admin", s.Admin)
		mux.Handle("GET /admin/", s.Admin)
		mux.Handle("POST /admin/", s.Admin) // its buttons (see manage.go in package admin)
	}
	mux.HandleFunc("GET /offline", s.offlinePage())
	mux.HandleFunc("GET /", missing) // every other address
	return securityHeaders(mux)
}

// offlinePage is what sw.js saves to show when the site opens without a connection and it has no
// saved day left to show.
func (s *Server) offlinePage() http.HandlerFunc {
	page := s.plainPage("templates/offline.html")
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(page)
	}
}

// plainPage renders a page without menus, once.
func (s *Server) plainPage(name string) []byte {
	var page bytes.Buffer
	err := template.Must(template.ParseFS(files, name)).Execute(&page, pageData{
		Lang: pageLang, T: func(key string, args ...any) string { return translate(pageLang, key, args...) }, B: tr, Version: s.version,
	})
	if err != nil {
		panic(err) // TestNotFound and TestOfflinePage keep them valid
	}
	return page.Bytes()
}

// notFoundPage answers for an address that doesn't exist: with a page that leads to the menus
// for someone who opened it in a browser, and one line of text for anything else (scripts and
// scanners). The page is always the same, so it is made once, and says nothing of the address.
func (s *Server) notFoundPage() http.HandlerFunc {
	page := s.plainPage("templates/notfound.html")
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !strings.Contains(r.Header.Get("Accept"), "text/html") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write(page)
	}
}

// home renders the main page for the requested (or best) day.
func (s *Server) home(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	now := time.Now().In(s.Zone)
	// A link to a day that has passed (an old bookmark or shared link) moves on to today.
	// Without menus today, it drops the day instead, so the page picks the next day with
	// menus and says so. The redirect is temporary, because "today" changes.
	today := now.Format(time.DateOnly)
	// The days of this week that have passed are kept for the week view of a canteen (see
	// week.js), which asks for them with past=1; nothing links to them, and any other request
	// for a past day moves on as below. One without menus is not found.
	if q.Get("past") == "1" {
		day, err := time.ParseInLocation(time.DateOnly, q.Get("day"), s.Zone)
		date := day.Format(time.DateOnly)
		if err != nil || date >= today || date < menu.WeekStart(now).Format(time.DateOnly) || !slices.Contains(s.Store.Dates(), date) {
			http.NotFound(w, r)
			return
		}
		s.sendDay(w, r, "past "+date, s.Domain != "" && s.Domain != "localhost", now, func() pageData {
			return s.buildPage(pageLang, date, "", day.Add(12*time.Hour)) // as if on that day
		}, "")
		return
	}
	// "Tomorrow", a shortcut of the app on the home screen (see manifest.json), is the next day
	// with menus, else the day after today (which then says it has none, and shows the next).
	if q.Get("day") == "tomorrow" {
		next := now.AddDate(0, 0, 1).Format(time.DateOnly)
		dates := s.Store.Dates() // once: a refresh may change them
		if i := slices.IndexFunc(dates, func(d string) bool { return d > today }); i >= 0 {
			next = dates[i]
		}
		q.Set("day", next)
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, "/?"+q.Encode(), http.StatusFound)
		return
	}
	if day := q.Get("day"); day != "" && day < today {
		if _, err := time.Parse(time.DateOnly, day); err == nil {
			if slices.Contains(s.Store.Dates(), today) {
				q.Set("day", today)
			} else {
				q.Del("day")
			}
			if q.Get("dish") != "" {
				q.Set("was", day) // a shared dish's link: app.js says that its day has passed (see share.js)
			}
			// Not kept by Cloudflare either: "today" changes at midnight.
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, "/?"+q.Encode(), http.StatusFound)
			return
		}
	}
	key, kept := s.pageKey(q)
	s.sendDay(w, r, key, kept, now, func() pageData { return s.buildPage(pageLang, q.Get("day"), q.Get("meal"), now) }, q.Get("dish"))
}

// menuChanges counts the changes to what the pages show: the menus, and the names of allergens.
func (s *Server) menuChanges() uint64 { return s.Store.Changes() + s.Allergens.Changes() }

// sendDay answers with the page that build decides on, from the pages kept if it is one of them
// (see pageKey), and with the preview of a dish if its link names one (see share.js).
func (s *Server) sendDay(w http.ResponseWriter, r *http.Request, key string, kept bool, now time.Time, build func() pageData, dish string) {
	data := func() pageData {
		data := build()
		data.SiteURL = s.siteURL(r)
		return data
	}
	lang := r.URL.Query().Get("lang")
	if kept {
		page, err := s.pages.get(key, now, s.menuChanges, func() (*renderedPage, error) { return s.renderKept(data()) })
		if err != nil {
			s.sendPage(w, r, nil, nil, err)
			return
		}
		html, gzip, err := s.withDish(page, dish, lang)
		s.sendPage(w, r, html, gzip, err)
		return
	}
	// One at a time: there is no end of such addresses, and making many of their pages at once
	// would leave nothing for everyone else.
	html, err := func() ([]byte, error) {
		s.making.Lock()
		defer s.making.Unlock()
		page := data()
		page.dishPreview(dish, lang)
		return s.render(page)
	}()
	s.sendPage(w, r, html, nil, err)
}

// sendPage answers with a page, compressed if that is there and the visitor can read it, or says
// that rendering it failed.
func (s *Server) sendPage(w http.ResponseWriter, r *http.Request, html, gzip []byte, err error) {
	if err != nil {
		s.Log.Error("rendering page", "err", err)
		http.Error(w, "could not show the menus", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// Browsers always ask again, since menus change. Cloudflare may answer from a copy up to a
	// minute old, which is faster than asking the server when others just opened the page. The
	// page is the same for everyone (see pageLang); what depends on the time of day, like which
	// canteens are open, app.js works out in the browser.
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("CDN-Cache-Control", "max-age=60")
	w.Header().Add("Vary", "Accept-Encoding")
	if gzip != nil && acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		html = gzip
	}
	_, _ = w.Write(html)
}

// health answers as long as the server runs; Docker's health check uses it. It also says when
// each source last refreshed, and lists as "stale" those that have not refreshed successfully
// for StaleAfter (or never). Stale menus still count as healthy: restarting the container
// would not bring a source back. "empty" lists the FOOD2050 menu pages ("canteen/meal") that
// have loaded without any dishes for three refreshes in a row: most likely moved to a new URL.
func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	updated := s.Store.Updated()
	stale := []string{}
	for _, source := range []string{"eth", "food2050"} {
		if at, ok := updated[source]; !ok || time.Since(at) > s.StaleAfter {
			stale = append(stale, source)
		}
	}
	empty := s.Store.Empty()
	if empty == nil {
		empty = []string{} // [] rather than null, so a monitor can look for "empty": []
	}
	writeJSON(w, map[string]any{"status": "ok", "version": s.Release, "stale": stale, "empty": empty, "updated": updated, "days": s.Store.Dates()})
}

// siteURL is the address visitors use, e.g. "https://mensa.miszori.dev". Link previews
// (Open Graph) need absolute URLs. It comes from Domain, so a request's Host header can't put
// another address into the page. Only without one (trying it out locally) is the request's
// address used.
func (s *Server) siteURL(r *http.Request) string {
	if s.Domain != "" && s.Domain != "localhost" {
		return "https://" + s.Domain
	}
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

// securityHeaders adds standard protective headers to every response. The page loads
// nothing from other sites except Cloudflare Web Analytics, so the content security policy
// can be strict.
func securityHeaders(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		w.Header().Set("Cross-Origin-Opener-Policy", "same-origin") // no other site keeps a hold of the window
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "geolocation=(self), camera=(), microphone=()") // location: sorting by distance
		h.ServeHTTP(w, r)
	})
}
