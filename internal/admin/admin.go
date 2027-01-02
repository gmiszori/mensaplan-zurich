// Package admin serves /admin: a page for the site's operator showing what happens behind the
// scenes: the server's load, the menu refreshes, the photo downloads and the latest warnings
// and errors (see package monitor), and the anonymous usage statistics. Its buttons fetch menus
// and photos again, and acknowledge warnings and errors (manage.go).
//
// It is meant to sit behind Cloudflare Access, which asks for the login; every request is
// checked for Access's signed token as well (see Access). Without Access configured, main.go
// doesn't serve the page at all, except for local development.
package admin

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/backup"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/script"
)

//go:embed admin.html admin.css app
var files embed.FS

// adminJS is admin.js, joined from its parts, the files in app/ (see script.Join).
var adminJS = script.Join(files, "app", []string{
	"base",      // numbers and times as text
	"charts",    // what each chart shows
	"kinds",     // the kinds of timeline: minutes, days, a day's clock
	"timeline",  // a timeline and its charts, drawn and zoomed
	"bars",      // the charts of the overview and by weekday, the tiles' small ones
	"parts",     // the parts of the page, one shown at a time
	"saved",     // the saved menus: a day's, and the search through all of them
	"history",   // the refreshes, as rows of blocks
	"live",      // the page keeps itself up to date
	"manage",    // the buttons
	"allergens", // what the allergen names stand for that the site doesn't know
	"slide",     // asks before a restore or restart, with a slider
	"backups",   // the backups: made, checked and restored
	"restart",   // restarts the server
	"start",     // sets the page up
})

var page = template.Must(template.ParseFS(files, "admin.html"))

// Page serves the admin page (/admin), the data for its charts (/admin/data.json), the saved
// menus (/admin/saved.json), and its CSS and JS.
type Page struct {
	Monitor *monitor.Monitor
	Photos  *photos.Handler
	Store   *menu.Store
	// Allergens, if set, are the names to decide on (see allergens.go).
	Allergens *menu.AllergenNames
	Catalog   *catalog.Catalog
	Zone      *time.Location
	Release   string // the running version
	// StaticVersion is the site's static files' version (web.Server.StaticVersion): the page
	// uses the site's stylesheet.
	StaticVersion string
	StaleAfter    time.Duration // as in web.Server: when a source counts as stale
	// Access checks the Cloudflare Access token. Nil means no check: only for local
	// development (ADMIN_DEV=1, see main.go).
	Access  *Access
	Fetcher Fetcher          // optional: without it, there are no buttons for the menus
	Archive *archive.Archive // optional: the menus of past days, for the part "Data"
	Backups *backup.Service  // optional: without it, the part "Data" says there are none
	// Restart, if set, stops the server, for Docker to start it again.
	Restart func()
	Started time.Time // when the server started: how the page sees that it has again
	// CodeLine, if set, is the code at a place in the site's script (web.CodeLine), shown
	// beside the errors the usage reports tell of.
	CodeLine func(place string) string
	Log      *slog.Logger

	retrying atomic.Int32 // photos being downloaded again (retryPhotos)
	fetches  limiter
	refused  refusals
	finding  sync.Mutex // held by the search running (find)
}

func (p *Page) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	if p.Access != nil {
		if _, err := p.Access.Check(r); err != nil {
			// Cloudflare turns away anyone not logged in, so a refused request reached the
			// server some other way: worth a warning.
			if n := p.refused.add(time.Now()); n > 0 {
				p.Log.Warn("admin page refused", "requests", n, "err", err)
			}
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
	}
	if r.Method == http.MethodPost {
		p.act(w, r)
		return
	}
	switch r.URL.Path {
	case "/admin":
		v := p.view()
		v.cutLogs(r.URL.Query().Get("logs"))
		var b strings.Builder
		if err := page.Execute(&b, v); err != nil {
			p.Log.Error("rendering the admin page failed", "err", err)
			http.Error(w, "rendering failed", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(b.String()))
	case "/admin/data.json":
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(p.data())
	case "/admin/saved.json":
		p.saved(w, r)
	case "/admin/manage.json":
		p.progress(w)
	case "/admin/admin.css":
		http.ServeFileFS(w, r, files, "admin.css")
	case "/admin/admin.js":
		http.ServeContent(w, r, "admin.js", time.Time{}, bytes.NewReader(adminJS))
	default:
		http.NotFound(w, r)
	}
}

type view struct {
	Problems      bool // something needs a look: the overview gets a red dot
	Unseen        unseen
	Now           string
	Clock         string // the time of day, with seconds
	ClockMS       int64  // the same as Unix milliseconds, from which admin.js goes on
	Release       string
	StaticVersion string
	Uptime        string
	Tiles         []tile
	Sources       []source
	Portions      portionsView
	Empty         []string // FOOD2050 pages listed as empty by /healthz, without those acknowledged
	KnownEmpty    []string // those acknowledged
	Days          []dayRow
	Photos        photoView
	Usage         usageView
	Stored        []storedRow
	Canteens      []catalog.Canteen // to choose from in the saved menus
	Logs          []logRow
	LogLines      int  // how many there are, with those cutLogs left out
	NextLogs      int  // how many "Show more" asks for, or 0 if all are there
	CanFetch      bool // there is a Fetcher
	CanRestart    bool
	Targets       []target // what the buttons under Menus can fetch
	Failing       []target // those whose latest fetch failed
	Allergens     []allergenRow
	OpenAllergens int // how many of them nobody decided on
	Backups       backupsView
	Puzzle        bool // the usage reports' puzzle was sampled in the kept minutes: its chart
	Sync          bool // there were sync chains on a kept day: their chart
}

// unseen is what hasn't been acknowledged yet. That is about warnings and errors, which stay
// after their cause has gone, and pages without menus (view.Empty), which may well be as they
// should. What fails right now is a problem in any case.
type unseen struct {
	Text   string // e.g. "server errors, 3 warnings or errors in the log"; "" if there is nothing
	Status string // the class of the status dot: "closed" if it makes a problem, else "warn"
	Until  int64  // when the page was made, in Unix nanoseconds: what came later wasn't on it
}

type tile struct {
	Label, Value, Note string
	Change             change // beside the value, if there is something to compare with
	Status             string // "", "good" or "critical"
	Spark              string // what its small chart shows (see SPARKS in bars.js)
	Target             string // the id of the section or chart that shows it bigger
	Range              int    // the slots the target's timeline then shows, or 0 to leave it
}

type source struct {
	Name, Updated string
	Stale         bool
}

// portionsView is the line about the weights of ETH's portions, below the sources.
type portionsView struct {
	Status string // the class of the status dot, "" if no refresh has tried to read them
	Text   string
}

type dayRow struct {
	Date                                                          string
	Requests, Errors, Refreshes, RefreshFailures                  int
	PhotoDownloads, PhotoGone, PhotoFailures, PhotoLogos, Reports int
	SyncOpened                                                    int // sync chains opened, each once
}

type photoView struct {
	Files, Size string
	Failures    []photoRow
}

type photoRow struct {
	Key, Err, When string
}

// view collects what the page shows.
func (p *Page) view() view {
	snap := p.Monitor.Snapshot()
	now := snap.Now.In(p.Zone)
	v := view{
		Now:           now.Format("Mon 02.01.2006 15:04"),
		Clock:         now.Format(time.TimeOnly),
		ClockMS:       now.UnixMilli(),
		Release:       p.Release,
		StaticVersion: p.StaticVersion,
		Uptime:        duration(now.Sub(snap.Started)),
	}
	v.Sources = p.sources(now)
	for _, page := range p.Store.Empty() {
		if slices.Contains(snap.AckedEmpty, page) {
			v.KnownEmpty = append(v.KnownEmpty, page)
		} else {
			v.Empty = append(v.Empty, page)
		}
	}
	v.Portions = p.portions(snap, now)
	v.CanRestart = p.Restart != nil
	v.CanFetch, v.Targets = p.Fetcher != nil, p.targets(snap, now)
	v.Failing = failing(v.Targets)
	v.Allergens, v.OpenAllergens = p.allergens(now)
	v.Backups = p.backups(now)
	v.Days = p.days(snap, now)
	v.Photos = p.photos(now)
	v.Usage = p.usage(snap, now)
	v.Stored, v.Canteens = p.stored(snap, now), p.Catalog.Canteens
	v.Tiles = p.tiles(snap, now, len(v.Failing), v.Usage)
	v.Puzzle = slices.ContainsFunc(snap.Minutes, func(m monitor.Minute) bool { return m.Puzzle > 0 })
	for _, d := range snap.Days {
		v.Sync = v.Sync || d.SyncChains > 0 || d.SyncOpened > 0
	}
	logged := 0 // warnings and errors in the list that aren't acknowledged
	if p.Monitor.Logs != nil {
		entries := p.Monitor.Logs.Entries()
		// Every refresh warns of a page that is still empty: known, so are those warnings.
		acked := func(e monitor.LogEntry) bool {
			return !e.Time.After(snap.Acked) ||
				e.Message == monitor.EmptyWarning && slices.Contains(snap.AckedEmpty, e.Field("canteen")+"/"+e.Field("meal"))
		}
		v.Logs = p.logRows(entries, now, acked)
		for _, e := range entries {
			if acked(e) {
				continue
			}
			logged++
			if e.Level >= slog.LevelError && now.Sub(e.Time) < 24*time.Hour {
				v.Problems = true
			}
		}
	}
	var parts []string
	if snap.LastError.After(snap.Acked) && now.Sub(snap.LastError) < 24*time.Hour {
		v.Problems = true
		parts = append(parts, "server errors")
	}
	if logged > 0 {
		parts = append(parts, count(logged)+" in the list of warnings and errors")
	}
	v.Unseen = unseen{Text: strings.Join(parts, ", "), Status: "warn", Until: snap.Now.UnixNano()}
	if v.Problems {
		v.Unseen.Status = "closed"
	}
	// The tiles mark server errors not acknowledged yet and a failed refresh.
	for _, t := range v.Tiles {
		if t.Status == "critical" {
			v.Problems = true
		}
	}
	for _, s := range v.Sources {
		v.Problems = v.Problems || s.Stale
	}
	v.Problems = v.Problems || len(v.Empty) > 0 || len(v.Photos.Failures) > 0 || v.OpenAllergens > 0 || v.Backups.Problem != ""
	return v
}

func (p *Page) sources(now time.Time) []source {
	updated := p.Store.Updated()
	var out []source
	for _, name := range []string{"eth", "food2050"} {
		s := source{Name: map[string]string{"eth": "ETH", "food2050": "FOOD2050"}[name], Updated: "never", Stale: true}
		if at, ok := updated[name]; ok {
			s.Updated = when(at.In(p.Zone), now) + " (" + duration(now.Sub(at)) + " ago)"
			s.Stale = now.Sub(at) > p.StaleAfter
		}
		out = append(out, s)
	}
	return out
}

// portions says how the latest reading of the portions' weights went. A failure is only a warning
// beside the sources: the menus are complete, and the weights known from before stay.
func (p *Page) portions(snap monitor.Snapshot, now time.Time) portionsView {
	failed := ""
	for _, r := range slices.Backward(snap.Runs) {
		if r.Portions == nil {
			continue
		}
		at := r.Start.In(p.Zone)
		switch {
		case r.Portions.Err != "" && failed == "":
			failed = r.Portions.Err
		case r.Portions.Err == "" && failed == "":
			return portionsView{"open", found(*r.Portions) + ", last read " + when(at, now) + " (" + duration(now.Sub(at)) + " ago)"}
		case r.Portions.Err == "":
			return portionsView{"warn", "not read since " + when(at, now) + ", keeping the earlier ones: " + failed}
		}
	}
	if failed != "" {
		return portionsView{"warn", "can't be read: " + failed}
	}
	return portionsView{}
}

// found is how many dishes have a weight, e.g. "230 of 242 ETH dishes".
func found(p monitor.Portions) string {
	return fmt.Sprintf("%d of %d ETH dishes", p.Found, p.Dishes)
}

// tiles are the headline numbers. failing is how many targets failed when they were last
// fetched.
func (p *Page) tiles(snap monitor.Snapshot, now time.Time, failing int, u usageView) []tile {
	since, before := now.Add(-24*time.Hour).Unix(), now.Add(-48*time.Hour).Unix()
	var requests, requestsBefore, pages, errors int
	var pageTime monitor.Histogram
	var last *monitor.Minute
	for i, m := range snap.Minutes {
		if m.Heap > 0 {
			last = &snap.Minutes[i]
		}
		if m.At < since {
			if m.At >= before {
				requestsBefore += visitors(m)
			}
			continue
		}
		requests += visitors(m)
		pages += m.Requests[monitor.GroupPage]
		errors += m.Status[4]
		for j := range pageTime {
			pageTime[j] += m.PageTime[j]
		}
	}
	against := func(c change, what, without string) string {
		if c.Text == "" {
			return without
		}
		return "against " + what
	}
	tiles := []tile{
		{Label: "Browsers · 24 h", Value: count(u.Day), Change: u.DayChange, Note: against(u.DayChange, "the 24 h before", "that sent their daily report"), Spark: "browsers", Target: "h-traffic", Range: 14 * 144},
		{Label: "Yesterday", Value: count(u.Yesterday), Change: u.YesterdayChange, Note: against(u.YesterdayChange, "the "+now.AddDate(0, 0, -1).Format("Monday")+" before", "browsers, "+u.Date), Spark: "weekday", Target: "h-weekdays"},
		{Label: "Requests · 24 h", Value: count(requests), Change: changed(requests, requestsBefore), Note: count(pages) + " of them page loads", Spark: "requests", Target: "h-load", Range: 24 * 60},
	}
	errTile := tile{Label: "Server errors", Value: count(errors), Note: "5xx, last 24 h", Status: "good", Spark: "errors", Target: "c-errors", Range: 24 * 60}
	switch {
	case errors > 0 && snap.LastError.After(snap.Acked):
		errTile.Status = "critical"
	case errors > 0:
		errTile.Note += ", acknowledged"
	}
	p95 := "–"
	if v, ok := percentile(pageTime, 0.95); ok {
		p95 = "≤ " + ms(v)
	}
	tiles = append(tiles, errTile, tile{Label: "Page time p95", Value: p95, Note: "last 24 h", Spark: "page", Target: "c-page", Range: 24 * 60})
	if last != nil {
		tiles = append(tiles, tile{Label: "Memory", Value: mib(float64(last.Memory)), Note: fmt.Sprintf("heap %s, %d goroutines", mib(float64(last.Heap)), last.Goroutines), Spark: "memory", Target: "c-memory", Range: 24 * 60})
	}
	// The last refresh of everything. What failed in it and has been fetched since isn't
	// failing any more.
	for _, r := range slices.Backward(snap.Runs) {
		if len(r.Only) > 0 {
			continue
		}
		t := tile{Label: "Last refresh", Value: duration(now.Sub(r.Start)) + " ago", Note: "took " + duration(r.Took), Status: "good", Spark: "refreshes", Target: "h-refresh"}
		if failing > 0 {
			t.Status, t.Note = "critical", fmt.Sprintf("%d failing; took %s", failing, duration(r.Took))
		}
		tiles = append(tiles, t)
		break
	}
	return tiles
}

// days builds the table of the last two weeks, newest first.
func (p *Page) days(snap monitor.Snapshot, now time.Time) []dayRow {
	var rows []dayRow
	for i := range 14 {
		day := now.AddDate(0, 0, -i)
		if d, ok := snap.Days[day.Format(time.DateOnly)]; ok {
			rows = append(rows, dayRow{Date: day.Format("Mon 02.01."), Requests: d.Requests, Errors: d.Errors,
				Refreshes: d.Refreshes, RefreshFailures: d.RefreshFailures, PhotoDownloads: d.PhotoDownloads,
				PhotoGone: d.PhotoGone, PhotoFailures: d.PhotoFailures, PhotoLogos: d.PhotoLogos, Reports: d.Usage["reports"], SyncOpened: d.SyncOpened})
		}
	}
	return rows
}

func (p *Page) photos(now time.Time) photoView {
	s := p.Photos.Status()
	v := photoView{Files: count(s.Files), Size: mib(float64(s.Bytes))}
	for _, f := range s.Failures {
		v.Failures = append(v.Failures, photoRow{Key: f.Key, Err: f.Err, When: when(f.At.In(p.Zone), now)})
	}
	return v
}
