// The site for the browser tests: the real web server, with menus made up here instead of
// fetched from the canteens, so the tests don't depend on what the canteens publish (or on
// weekends and holidays without menus). Photos go through the real photo handler, from a
// made-up source in this program.
//
//	go run ./test/browser/site -addr 127.0.0.1:18090
//
// Photos are sent with Cache-Control: no-store, so the browser keeps no copy of its own: the
// tests see only what the offline worker saved. Pages come without Cloudflare's analytics,
// which the tests have no business reaching.
//
// The admin page is at /admin, without a login, recording the test site's own requests. Its backups
// go to a storage service in this program, which starts with six from the nights before that can't be
// used. Restoring one, or a restart, changes nothing here, but drops every connection for a second, as
// the real server does.
//
// It prints "ready <address>" once it listens. Besides the site, it answers a few addresses
// the tests use to change things:
//
//	POST /__test/change?day=YYYY-MM-DD   renames the first dish of that day ("... (changed)")
//	POST /__test/photo?day=YYYY-MM-DD    gives the dish of that day without a photo (the
//	                                     third lunch dish of the first canteen) one, as when a
//	                                     photo comes later; answers "photo <canteen> <day>"
//	POST /__test/unknown?day=YYYY-MM-DD  the first canteen's first lunch dish of that day no
//	                                     longer says its allergens
//	POST /__test/fetched?at=unix         the menus were last fetched then, without a change
//	POST /__test/mode?delay=ms           answers everything after that long
//	POST /__test/mode?down=1             drops every connection, as if offline
//	POST /__test/mode?hang=1             answers nothing, as iPhones in flight mode do: their
//	                                     requests wait instead of failing. Photos already on
//	                                     their way come only in part.
//	POST /__test/mode?pagedelay=ms       answers the pages after that long, but /api/days at once
//	POST /__test/mode?photodelay=ms      answers the large photos after that long
//	POST /__test/mode?thumbdelay=ms      answers the small photos after that long
//	POST /__test/mode?deployed=1         as after a deploy: the pages link another version of
//	                                     the static files, and their hashes change, those in
//	                                     /api/days too (their menus' hashes stay), which names
//	                                     that version
//	POST /__test/mode?release=1          pages name their release (see Release)
//	POST /__test/mode                    back to normal
//	POST /__test/warn?text=...           logs a warning with that text, for the admin page's list
//	GET  /__test/log                     the page and /api/days requests since the last call
//	                                     (pages fetched by app.js are marked " (app)")
//	GET  /__test/stats                   the usage reports counted since the last call, and
//	                                     the bodies of all reports POSTed (valid or not)
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"hash/fnv"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mensaplan/internal/admin"
	"mensaplan/internal/archive"
	"mensaplan/internal/ascii"
	"mensaplan/internal/backup"
	"mensaplan/internal/backup/backuptest"
	"mensaplan/internal/catalog"
	"mensaplan/internal/chains"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/stats"
	"mensaplan/internal/web"
)

// Days is how many days have menus, from today on.
const Days = 5

// Release is the site's version: after every release in changelog.json, so the settings list
// them all. Pages say they are of no release (data-release="") unless /__test/mode?release=1,
// so the window with what's new (news.js) shows only in the tests about it.
const Release = "999.0.0"

func main() {
	addr := flag.String("addr", "127.0.0.1:18090", "where to listen")
	flag.Parse()

	zone, err := time.LoadLocation("Europe/Zurich")
	if err != nil {
		log.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		log.Fatal(err)
	}
	dir, err := os.MkdirTemp("", "mensaplan-browser-test-")
	if err != nil {
		log.Fatal(err)
	}
	defer os.RemoveAll(dir)
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		log.Fatal(err)
	}

	allergens, err := menu.OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if err != nil {
		log.Fatal(err)
	}

	// The photo source: a 1200x800 picture in a colour of its own for every address.
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := fnv.New32a()
		h.Write([]byte(r.URL.Path))
		v := h.Sum32()
		img := image.NewRGBA(image.Rect(0, 0, 1200, 800))
		draw.Draw(img, img.Bounds(), &image.Uniform{color.RGBA{uint8(v), uint8(v >> 8), uint8(v >> 16), 255}}, image.Point{}, draw.Src)
		_ = jpeg.Encode(w, img, nil)
	}))
	defer source.Close()

	fill(store, cat, zone, source.URL)
	store.MarkUpdated("eth", time.Now())
	store.MarkUpdated("food2050", time.Now())
	store.SetEmpty([]string{"uzh-seerose/dinner"}) // for the admin page
	for _, c := range cat.Canteens {
		store.MarkFetched(c.ID, time.Now())
	}

	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	photoHandler := &photos.Handler{
		Dir: filepath.Join(dir, "photos"), Lookup: store.PhotoURL, HTTP: source.Client(),
		Allowed: []string{source.URL + "/"}, Log: logger,
	}
	// The Informatiker mode's photos, as on the real site.
	photoHandler.ASCII = ascii.Draw
	past, err := lastWeek(filepath.Join(dir, "archive"), cat, zone)
	if err != nil {
		log.Fatal(err)
	}
	site := &web.Server{
		Catalog: cat, Store: store, Allergens: allergens, Zone: zone, Log: logger, Release: Release, History: past,
		Photos: photoHandler, StaleAfter: 6 * time.Hour,
	}
	if err := writeHistory(filepath.Join(dir, "monitor.json"), zone); err != nil {
		log.Fatal(err)
	}
	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), zone)
	if err != nil {
		log.Fatal(err)
	}
	mon.Sample()
	recordRuns(mon, cat)
	// The data directory's size, for the admin page's storage chart.
	mon.SetStorageDir(dir)
	mon.Sample()
	mon.Logs = monitor.NewLogRing(slog.NewTextHandler(io.Discard, nil)) // not DiscardHandler: it takes no records at all
	logProblems(slog.New(mon.Logs), cat)
	// One usage report today, for the admin page's table: in English, nothing starred.
	mon.CountUsage(map[string]string{"app": "no", "lang": "en", "theme": "system", "stars": "0", "favourites": "0"})
	// A server error, for Acknowledge on the admin page.
	mon.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "photo unavailable", http.StatusBadGateway)
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/photos/aa.jpg", nil))
	t := &controls{store: store, allergens: allergens, catalog: cat, photoSource: source.URL, warnings: slog.New(mon.Logs)}
	site.Stats = &stats.Handler{Count: t.countStats, Bits: 8, Place: web.ErrorPlace} // solved at once: the tests wait only seconds
	syncChains, err := chains.Open(filepath.Join(dir, "sync"), slog.New(slog.DiscardHandler))
	if err != nil {
		log.Fatal(err)
	}
	syncChains.Bits = 8
	site.Sync = syncChains
	storage := backuptest.New()
	defer storage.Close()
	for night := 1; night <= 6; night++ {
		storage.Put(time.Now().UTC().AddDate(0, 0, -night).Format("mensaplan-20060102T150405Z.backup"), make([]byte, 5<<20))
	}
	storage.Lock(true)
	bucket, err := backup.NewBucket(storage.Bucket(), "test", "test")
	if err != nil {
		log.Fatal(err)
	}
	backups := &backup.Service{Dir: dir, Storage: bucket, Key: make([]byte, 32), Zone: zone, Log: logger}
	page := &admin.Page{
		Monitor: mon, Photos: photoHandler, Store: store, Allergens: allergens, Catalog: cat, Zone: zone, Release: "test",
		StaticVersion: site.StaticVersion(), StaleAfter: site.StaleAfter, Log: logger,
		Fetcher: &fetcher{mon: mon, catalog: cat}, Archive: past, CodeLine: web.CodeLine, Backups: backups, Started: time.Now(),
	}
	site.Admin = page
	page.Restart = func() {
		go func() {
			time.Sleep(100 * time.Millisecond) // this answer still goes out
			t.setDown(true)
			time.Sleep(time.Second)
			page.Started = time.Now() // no request meanwhile reads it
			t.setDown(false)
		}()
	}
	backups.Restart = func() {
		t.setDown(true)
		time.Sleep(time.Second)
		again := &backup.Service{Dir: dir, Storage: bucket, Key: backups.Key, Zone: zone, Log: logger, Restart: backups.Restart}
		again.Restored(7, nil)
		page.Backups = again // no request meanwhile reads it
		t.setDown(false)
	}
	t.site = mon.Middleware(site.Handler())

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("ready", listener.Addr())
	log.Fatal(http.Serve(listener, t))
}

// logProblems logs what a refresh does while a source is down, and a warning with a text of 600
// characters that can't be broken anywhere, for the admin page's list.
func logProblems(log *slog.Logger, cat *catalog.Catalog) {
	log.Warn("a long one", "err", strings.Repeat("x", 600))
	for _, c := range cat.Canteens {
		if len(c.Food2050) > 0 {
			for _, week := range []string{"2026-12-14", "2026-12-21", "2026-12-28"} {
				log.Warn("FOOD2050 refresh failed, keeping previous menus", "canteen", c.ID, "week", week, "err", "Get \"https://food2050.example/"+strings.Repeat(c.ID, 30)+"\": server misbehaving")
			}
		}
	}
}

// fetcher stands in for the menus' refresher, for the buttons under Menus: a refresh takes half
// a second and always goes well. It changes no menus.
type fetcher struct {
	mon     *monitor.Monitor
	catalog *catalog.Catalog
	busy    atomic.Bool
}

func (f *fetcher) Busy() bool { return f.busy.Load() }

func (f *fetcher) Fetch(only []string) error {
	if !f.busy.CompareAndSwap(false, true) {
		return errors.New("a refresh is running already")
	}
	go func() {
		defer f.busy.Store(false)
		run := monitor.Run{Start: time.Now(), Manual: true, Only: only, Took: 500 * time.Millisecond}
		time.Sleep(run.Took)
		if run.Includes(monitor.TargetETH) {
			run.Portions = &monitor.Portions{Dishes: 242, Found: 230}
		}
		for _, c := range f.catalog.Canteens {
			for _, p := range c.Food2050 {
				if run.Includes(c.ID) {
					run.Pages = append(run.Pages, monitor.Page{Canteen: c.ID, Meal: p.Meal, Result: monitor.PageOK})
				}
			}
		}
		f.mon.RecordRun(run)
	}()
	return nil
}

// writeHistory saves usage reports for the 35 days before today, as if the site had run then:
// on a Monday 10, a Tuesday 20, up to 70 on a Sunday, and 4 more in the latest week.
func writeHistory(path string, zone *time.Location) error {
	days := map[string]monitor.Day{}
	for i := 1; i <= 35; i++ {
		day := time.Now().In(zone).AddDate(0, 0, -i)
		n := 10 * ((int(day.Weekday())+6)%7 + 1)
		if i <= 7 {
			n += 4
		}
		days[day.Format(time.DateOnly)] = monitor.Day{Usage: map[string]int{"reports": n}}
	}
	data, err := json.Marshal(map[string]any{"version": 1, "days": days})
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

// recordRuns records 45 refreshes for the admin page, one an hour up to now. In the latest, the
// first menu page had no dishes and the second failed; in the one before, ETH failed with a long
// error, so the portions' weights weren't read. All others went well.
func recordRuns(mon *monitor.Monitor, cat *catalog.Catalog) {
	const runs = 45
	for i := range runs {
		run := monitor.Run{Start: time.Now().Add(-time.Duration(runs-1-i) * time.Hour), Took: 30 * time.Second, DetailsFetched: 122, DetailsCached: 204,
			Portions: &monitor.Portions{Dishes: 242, Found: 230}}
		for _, c := range cat.Canteens {
			for _, p := range c.Food2050 {
				run.Pages = append(run.Pages, monitor.Page{Canteen: c.ID, Meal: p.Meal, Result: monitor.PageOK})
			}
		}
		if i == runs-1 {
			run.Pages[0].Result = monitor.PageEmpty
			run.Pages[1].Result, run.Pages[1].Err = monitor.PageFailed, "503 Service Unavailable"
		}
		if i == runs-2 {
			run.Portions = nil
			run.ETH = "eth: english menus: GET https://eth.example/cookpit-pub-services/v1/weeklyrotas?client-id=test&lang=en&rs-first=0&rs-size=50&valid-after=2026-12-14: " + strings.Repeat("x", 600) + " (the end)"
		}
		mon.RecordRun(run)
	}
}

// fill puts Days days of menus into the store: four canteens, each with three dishes for
// lunch and two for dinner, most of them with a photo and some with nutrition values, and a
// fifth on the last day only. The days of this week before today have menus too, for the week
// view (day 0, day -1, ...).
func fill(store *menu.Store, cat *catalog.Catalog, zone *time.Location, photoSource string) {
	today := time.Now().In(zone)
	passed := int(today.Sub(menu.WeekStart(today)).Hours() / 24) // days of this week before today
	from := today.AddDate(0, 0, -passed).Format(time.DateOnly)
	to := today.AddDate(0, 0, Days-1).Format(time.DateOnly)
	diets := []string{"vegan", "vegetarian", "meat", "fish"}
	for c, canteen := range cat.Canteens[:4] {
		days := map[string]menu.Day{}
		for d := -passed; d < Days; d++ {
			date := today.AddDate(0, 0, d).Format(time.DateOnly)
			dish := func(meal string, n int) menu.Dish {
				name := fmt.Sprintf("%s %s %d, day %d", canteen.ID, meal, n+1, d+1)
				dish := menu.Dish{
					Name: menu.Same(name), Description: menu.Same(fmt.Sprintf("With a side of test data (day%d, %s%d)", d+1, meal, n+1)), // words that only this day has, and only these dishes
					Diet: diets[(c+n)%len(diets)], Allergens: []string{"gluten"},
					Prices: menu.Prices{Student: 6.5 + float64(n), Staff: 9, External: 11.5},
				}
				if n < 2 { // the third dish of a meal has no photo
					dish.Photo = photoSource + "/" + strconv.Itoa(c) + "/" + date + "/" + meal + strconv.Itoa(n) + ".jpg"
				}
				if n == 1 { // the second has nutrition values; every other canteen says the portion's weight
					dish.Nutrition = &menu.Nutrition{Per100g: menu.Nutrients{
						"energy": 130.4, "fat": 4.5, "saturates": 1.2, "carbohydrates": 15, "sugars": 2.1, "protein": 6, "salt": 0.9,
					}}
					if c%2 == 0 {
						dish.Nutrition.PortionGrams = 350
					}
				}
				return dish
			}
			days[date] = menu.Day{
				Lunch:  menu.Meal{From: "11:00", To: "14:00", Dishes: []menu.Dish{dish("lunch", 0), dish("lunch", 1), dish("lunch", 2)}},
				Dinner: menu.Meal{From: "17:00", To: "23:59", Dishes: []menu.Dish{dish("dinner", 0), dish("dinner", 1)}},
			}
		}
		store.Replace(canteen.ID, from, to, days)
	}
	// A fifth canteen serves only on the last day, but served every day the week before (see
	// lastWeek), so it is listed under "No lunch" and "No dinner" on the others. The rest of the
	// catalog never serves, and isn't; nor is a sixth, which last week served only on the weekday
	// of the last day.
	last := today.AddDate(0, 0, Days-1).Format(time.DateOnly)
	dish := func(name string) menu.Dish {
		return menu.Dish{Name: menu.Same(cat.Canteens[4].ID + " " + name), Diet: "vegan", Allergens: []string{"gluten"},
			Prices: menu.Prices{Student: 7, Staff: 9, External: 11.5}}
	}
	store.Replace(cat.Canteens[4].ID, last, last, map[string]menu.Day{last: {
		Lunch:  menu.Meal{From: "11:00", To: "14:00", Dishes: []menu.Dish{dish("late lunch")}},
		Dinner: menu.Meal{From: "17:00", To: "23:59", Dishes: []menu.Dish{dish("late dinner")}},
	}})
}

// lastWeek is the archive with last week's menus: the fifth canteen served lunch and dinner every
// day, the sixth only on the weekday of the last day offered.
func lastWeek(dir string, cat *catalog.Catalog, zone *time.Location) (*archive.Archive, error) {
	past := &archive.Archive{Dir: dir}
	if err := past.Load(); err != nil {
		return nil, err
	}
	meal := menu.Meal{From: "11:00", To: "14:00", Dishes: []menu.Dish{{Name: menu.Same("last week")}}}
	days := map[string]map[string]menu.Day{}
	for d := range Days {
		date := time.Now().In(zone).AddDate(0, 0, d-7).Format(time.DateOnly)
		days[date] = map[string]menu.Day{cat.Canteens[4].ID: {Lunch: meal, Dinner: meal}}
		if d == Days-1 {
			days[date][cat.Canteens[5].ID] = menu.Day{Lunch: meal, Dinner: meal}
		}
	}
	return past, past.Save(days)
}

// controls answers the tests' own addresses (see the top of this file) and passes everything
// else to the site, slowed down or dropped as the tests ask.
type controls struct {
	site        http.Handler
	store       *menu.Store
	allergens   *menu.AllergenNames
	catalog     *catalog.Catalog
	photoSource string
	warnings    *slog.Logger // the admin page's list

	mu         sync.Mutex
	delay      time.Duration
	pageDelay  time.Duration
	photoDelay time.Duration
	thumbDelay time.Duration
	down, hang bool
	deployed   bool
	release    bool
	hangSince  time.Time
	log        []string
	counted    []map[string]string // usage reports counted, see /__test/stats
	posted     []string            // bodies of every POST to /api/stats
}

func (c *controls) setDown(down bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.down = down
}

func (c *controls) countStats(fields map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.counted = append(c.counted, fields)
}

func (c *controls) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/__test/change":
		c.change(w, r.URL.Query().Get("day"))
		return
	case "/__test/unknown":
		day := r.URL.Query().Get("day")
		c.edit(w, day, func(d *menu.Day) {
			d.Lunch.Dishes = append([]menu.Dish{}, d.Lunch.Dishes...)
			d.Lunch.Dishes[0].Allergens = nil
			if r.URL.Query().Has("known") { // and back
				d.Lunch.Dishes[0].Allergens = []string{"gluten"}
			}
		})
		return
	case "/__test/allergen": // a name that the site doesn't know, on that day's first lunch dish
		day, name := r.URL.Query().Get("day"), r.URL.Query().Get("name")
		c.edit(w, day, func(d *menu.Day) {
			d.Lunch.Dishes = append([]menu.Dish{}, d.Lunch.Dishes...)
			d.Lunch.Dishes[0].UnknownAllergens = []string{name}
			_, _ = c.allergens.Note(name, "ETH", c.catalog.Canteens[0].ID, d.Lunch.Dishes[0].Name.DE, time.Now())
		})
		return
	case "/__test/fetched":
		at, _ := strconv.ParseInt(r.URL.Query().Get("at"), 10, 64)
		for _, canteen := range c.catalog.Canteens {
			c.store.MarkFetched(canteen.ID, time.Unix(at, 0))
		}
		return
	case "/__test/photo":
		c.photo(w, r.URL.Query().Get("day"))
		return
	case "/__test/warn":
		c.warnings.Warn(r.URL.Query().Get("text"))
		return
	case "/__test/mode":
		q := r.URL.Query()
		ms, _ := strconv.Atoi(q.Get("delay"))
		pageMS, _ := strconv.Atoi(q.Get("pagedelay"))
		photoMS, _ := strconv.Atoi(q.Get("photodelay"))
		thumbMS, _ := strconv.Atoi(q.Get("thumbdelay"))
		c.mu.Lock()
		c.delay, c.photoDelay = time.Duration(ms)*time.Millisecond, time.Duration(photoMS)*time.Millisecond
		c.pageDelay = time.Duration(pageMS) * time.Millisecond
		c.thumbDelay = time.Duration(thumbMS) * time.Millisecond
		if q.Has("hang") && !c.hang {
			c.hangSince = time.Now()
		}
		c.down, c.hang, c.deployed, c.release = q.Has("down"), q.Has("hang"), q.Has("deployed"), q.Has("release")
		c.mu.Unlock()
		return
	case "/__test/stats":
		c.mu.Lock()
		out := map[string]any{"counted": append([]map[string]string{}, c.counted...), "posted": append([]string{}, c.posted...)}
		c.counted, c.posted = nil, nil
		c.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
		return
	case "/api/stats":
		body, _ := io.ReadAll(io.LimitReader(r.Body, 4096))
		c.mu.Lock()
		c.posted = append(c.posted, string(body))
		c.mu.Unlock()
		r.Body = io.NopCloser(bytes.NewReader(body))
	case "/__test/log":
		c.mu.Lock()
		entries := c.log
		c.log = nil
		c.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(append([]string{}, entries...))
		return
	}

	started := time.Now()
	c.mu.Lock()
	delay, down := c.delay, c.down
	if r.URL.Path == "/" {
		delay += c.pageDelay
	}
	if r.URL.Path == "/api/days" || r.URL.Path == "/" && r.URL.RawQuery != "" {
		entry := r.URL.RequestURI()
		if r.Header.Get("X-Mensaplan-Page") == "1" {
			entry += " (app)"
		}
		c.log = append(c.log, entry)
	}
	c.mu.Unlock()
	if down {
		if conn, _, err := http.NewResponseController(w).Hijack(); err == nil {
			conn.Close()
		}
		return
	}
	time.Sleep(delay)
	if strings.HasPrefix(r.URL.Path, "/photos/") {
		c.mu.Lock()
		photoDelay := c.thumbDelay
		if strings.Contains(r.URL.Path, "-large") {
			photoDelay = c.photoDelay
		}
		c.mu.Unlock()
		time.Sleep(photoDelay)
	}
	c.mu.Lock()
	hang, under, deployed, release := c.hang, started.Before(c.hangSince), c.deployed, c.release
	c.mu.Unlock()
	if hang {
		// A photo already on its way starts to come, then stops; anything else gets no answer.
		if under && strings.HasPrefix(r.URL.Path, "/photos/") {
			w.Header().Set("Content-Type", "image/jpeg")
			w.Header().Set("Content-Length", "100000")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte{0xff, 0xd8, 0xff})
			_ = http.NewResponseController(w).Flush()
		}
		<-r.Context().Done()
		return
	}
	switch {
	case strings.HasPrefix(r.URL.Path, "/photos/"):
		w = &noStore{ResponseWriter: w}
	case r.URL.Path == "/":
		rewrite(w, r, c.site, func(body []byte) []byte {
			body = withoutAnalytics(body)
			if !release {
				body = bytes.Replace(body, []byte(`data-release="`+Release+`"`), []byte(`data-release=""`), 1)
			}
			if deployed {
				body = staticVersion.ReplaceAll(body, []byte("${1}0"))
				body = pageHash.ReplaceAll(body, []byte("${1}0"))
			}
			return body
		})
		return
	case strings.HasPrefix(r.URL.Path, "/static/") && r.URL.Query().Has("v") && deployed:
		// The site only knows its own version. What the pages link now is the current one, and
		// any other an old one (see cacheStatic in package web).
		q := r.URL.Query()
		v, current := strings.CutSuffix(q.Get("v"), "0")
		if !current {
			v = "old"
		}
		q.Set("v", v)
		r = r.Clone(r.Context())
		r.URL.RawQuery = q.Encode()
	case r.URL.Path == "/api/days" && deployed:
		rewrite(w, r, c.site, func(body []byte) []byte { return dayHash.ReplaceAll(body, []byte("${1}0")) }, "X-Mensaplan-Version")
		return
	}
	c.site.ServeHTTP(w, r)
}

// analytics is what has a page load Cloudflare's analytics script (see start.js).
var analytics = regexp.MustCompile(` data-analytics="[0-9a-f]+"`)

// withoutAnalytics leaves Cloudflare's analytics script out of a page.
func withoutAnalytics(page []byte) []byte {
	if !analytics.Match(page) && bytes.Contains(page, []byte("<html")) {
		log.Fatal("no analytics script in the page: update the analytics pattern")
	}
	return analytics.ReplaceAll(page, nil)
}

// After a deploy (see the top of this file), the version in the links to static files, the
// page's hash and those in /api/days get a 0 added: different, and still hexadecimal.
var (
	staticVersion = regexp.MustCompile(`(/static/[^"?]+\?v=[0-9a-f]+)`)
	pageHash      = regexp.MustCompile(`(data-hash="[0-9a-f]+)`)
	dayHash       = regexp.MustCompile(`("\d{4}-\d{2}-\d{2}": *"[0-9a-f]+)`)
)

// rewrite serves what the site answers, with its body changed by change, and a 0 added to the
// headers named.
func rewrite(w http.ResponseWriter, r *http.Request, site http.Handler, change func([]byte) []byte, headers ...string) {
	page := httptest.NewRecorder()
	site.ServeHTTP(page, r)
	body := page.Body.Bytes()
	if page.Code == http.StatusOK {
		body = change(body)
	}
	for name, values := range page.Header() {
		w.Header()[name] = values
	}
	for _, name := range headers {
		w.Header().Set(name, w.Header().Get(name)+"0")
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(page.Code)
	_, _ = w.Write(body)
}

// noStore sends a response with Cache-Control: no-store, whatever the handler set.
type noStore struct {
	http.ResponseWriter
	wrote bool
}

func (w *noStore) WriteHeader(code int) {
	if !w.wrote {
		w.wrote = true
		w.Header().Set("Cache-Control", "no-store")
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *noStore) Write(b []byte) (int, error) {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(b)
}

// change renames the first lunch and dinner dish of a day's first canteen, so the day's page
// changes.
func (c *controls) change(w http.ResponseWriter, day string) {
	menus := c.store.On(day)
	for _, canteen := range c.catalog.Canteens {
		d, ok := menus[canteen.ID]
		if !ok {
			continue
		}
		lunch := append([]menu.Dish{}, d.Lunch.Dishes...)
		dinner := append([]menu.Dish{}, d.Dinner.Dishes...)
		lunch[0].Name = menu.Same(lunch[0].Name.EN + " (changed)")
		dinner[0].Name = menu.Same(dinner[0].Name.EN + " (changed)")
		d.Lunch.Dishes, d.Dinner.Dishes = lunch, dinner
		c.store.Replace(canteen.ID, day, day, map[string]menu.Day{day: d})
		fmt.Fprintln(w, "changed", canteen.ID, day)
		return
	}
	http.Error(w, "no menus on "+day, http.StatusNotFound)
}

// edit changes a day of its first canteen.
func (c *controls) edit(w http.ResponseWriter, day string, change func(*menu.Day)) {
	menus := c.store.On(day)
	for _, canteen := range c.catalog.Canteens {
		if d, ok := menus[canteen.ID]; ok {
			change(&d)
			c.store.Replace(canteen.ID, day, day, map[string]menu.Day{day: d})
			fmt.Fprintln(w, "changed", canteen.ID, day)
			return
		}
	}
	http.Error(w, "no menus on "+day, http.StatusNotFound)
}

// photo gives the third lunch dish of a day's first canteen, the one without a photo, a photo,
// so the day's page changes by that photo only.
func (c *controls) photo(w http.ResponseWriter, day string) {
	menus := c.store.On(day)
	for _, canteen := range c.catalog.Canteens {
		d, ok := menus[canteen.ID]
		if !ok {
			continue
		}
		lunch := append([]menu.Dish{}, d.Lunch.Dishes...)
		lunch[2].Photo = c.photoSource + "/later/" + day + ".jpg"
		d.Lunch.Dishes = lunch
		c.store.Replace(canteen.ID, day, day, map[string]menu.Day{day: d})
		fmt.Fprintln(w, "photo", canteen.ID, day)
		return
	}
	http.Error(w, "no menus on "+day, http.StatusNotFound)
}
