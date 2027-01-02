package refresh

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/catalog"
	"mensaplan/internal/eth"
	"mensaplan/internal/food2050"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/sv"
)

func TestNext(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	soup := []menu.Dish{{Name: menu.Same("Soup")}}
	store.Replace("a", "2026-10-29", "2026-10-29", map[string]menu.Day{"2026-10-29": {
		Lunch:  menu.Meal{From: "11:15", To: "14:00", Dishes: soup},
		Dinner: menu.Meal{From: "17:30", To: "19:30"}, // no dinner menu: not an opening
	}})
	store.Replace("b", "2026-10-29", "2026-10-29", map[string]menu.Day{"2026-10-29": {
		Lunch:  menu.Meal{From: "11:00", To: "13:30", Dishes: soup},
		Dinner: menu.Meal{From: "16:45", To: "19:00", Dishes: soup},
	}})
	r := &Refresher{Store: store, Zone: zone}
	at := func(clock string) time.Time {
		t, _ := time.ParseInLocation("2006-01-02 15:04:05", "2026-10-29 "+clock, zone)
		return t
	}
	for _, c := range []struct{ now, want string }{
		{"08:00:00", "09:00:00"},
		{"10:59:00", "11:00:00"}, // an opening on the full hour
		{"11:00:30", "11:15:00"},
		{"11:15:00", "12:00:00"}, // just refreshed for the 11:15 opening
		{"16:01:10", "16:45:00"},
		{"17:10:00", "18:00:00"}, // the 17:30 dinner has no menu
		{"23:20:00", "00:00:00"},
	} {
		want := at(c.want)
		if c.want == "00:00:00" {
			want = want.AddDate(0, 0, 1)
		}
		if got := r.next(at(c.now)); !got.Equal(want) {
			t.Errorf("next(%s) = %s, want %s", c.now, got.In(zone).Format(time.DateTime), want.Format(time.DateTime))
		}
	}
}

// files answers requests with pages from the food2050 testdata, by URL path; anything else
// fails, so the test never goes online.
type files map[string]string

func (f files) RoundTrip(r *http.Request) (*http.Response, error) {
	name, ok := f[r.URL.Path]
	if !ok {
		return nil, fmt.Errorf("unexpected request %s", r.URL)
	}
	body, err := os.ReadFile(filepath.Join("..", "food2050", "testdata", name))
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// A page that loads but has no dishes in any week is logged at once, and listed for /healthz
// after emptyAfter refreshes in a row, so a menu that FOOD2050 moved to another address is
// noticed but a few empty minutes are not. A page with dishes again drops off the list; one
// whose canteen failed to load keeps its place.
func TestEmptyFood2050Page(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	client := food2050.New(&http.Client{Transport: files{
		"/full":  "week-2026-10.html",       // dishes in the week of 2026-10-26
		"/empty": "week-empty-2026-12.html", // the Obere Mensa's old menu channel, left empty
	}})
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, zone)
	// The dishes' detail pages count as fetched already, so they aren't requested.
	items, err := client.Week(context.Background(), "https://app.food2050.ch/full", monday)
	if err != nil {
		t.Fatal(err)
	}
	for _, list := range items {
		for _, it := range list {
			store.CacheDetail(it.DetailURL, menu.Detail{Prices: menu.Prices{Student: 1}})
		}
	}

	var logs bytes.Buffer
	r := &Refresher{
		Catalog: &catalog.Catalog{Canteens: []catalog.Canteen{
			{ID: "full", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/full", Meal: "lunch"}}},
			{ID: "empty", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/empty", Meal: "lunch"}}},
			{ID: "failing", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/failing", Meal: "lunch"}}},
			{ID: "fixed", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/full", Meal: "lunch"}}},
		}},
		Store: store, Food2050: client, Zone: zone,
		Log: slog.New(slog.NewTextHandler(&logs, nil)),
		// Earlier refreshes found "failing" and "fixed" empty; "fixed" has dishes again now.
		emptyRuns: map[string]int{"failing/lunch": emptyAfter, "fixed/lunch": emptyAfter},
	}
	for run := 1; run <= emptyAfter; run++ {
		r.refreshFood2050(context.Background(), monday)
		want := "[failing/lunch]"
		if run == emptyAfter {
			want = "[empty/lunch failing/lunch]"
		}
		if got := fmt.Sprint(store.Empty()); got != want {
			t.Errorf("after refresh %d: empty pages = %s, want %s", run, got, want)
		}
	}

	out := logs.String()
	if !strings.Contains(out, `msg="FOOD2050 canteen has no dishes, check its URL" canteen=empty`) {
		t.Errorf("no warning for the empty page; log:\n%s", out)
	}
	if strings.Contains(out, "no dishes, check its URL\" canteen=full") || strings.Contains(out, "no dishes, check its URL\" canteen=failing") {
		t.Errorf("warning for a page with dishes or one that failed; log:\n%s", out)
	}
	if len(store.On("2026-10-26")["full"].Lunch.Dishes) == 0 {
		t.Error("the page with dishes was not stored")
	}

	// What the admin page gets about each page of the last refresh.
	results := map[string]monitor.Page{}
	for _, p := range r.run.Pages {
		results[p.Canteen] = p
	}
	for canteen, want := range map[string]string{"full": monitor.PageOK, "empty": monitor.PageEmpty, "failing": monitor.PageFailed, "fixed": monitor.PageOK} {
		if got := results[canteen]; got.Result != want || got.Meal != "lunch" {
			t.Errorf("%s: page result %+v, want %s", canteen, got, want)
		}
	}
	if err := results["failing"].Err; !strings.HasPrefix(err, "week 2026-10-26: ") || !strings.Contains(err, "unexpected request") {
		t.Errorf("failing: error %q, want the first failed week and why", err)
	}
	// The detail pages were cached without a dish name, so they are read again, and this
	// test's transport refuses them.
	if n := r.details.failed.Load(); n == 0 {
		t.Error("failed detail pages weren't counted")
	}
}

// pages answers requests with the given bodies, by URL path, and counts the requests.
type pages struct {
	body     map[string][]byte
	mu       sync.Mutex
	requests map[string]int
}

func (p *pages) RoundTrip(r *http.Request) (*http.Response, error) {
	p.mu.Lock()
	p.requests[r.URL.Path]++
	p.mu.Unlock()
	body, ok := p.body[r.URL.Path]
	if !ok {
		return nil, fmt.Errorf("unexpected request %s", r.URL)
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// A detail page is cached for the dish it was fetched for: a canteen that swaps a planned dish
// shows a new dish at the same address. A page without a dish keeps what was cached for that
// dish, and a dish without prices isn't cached, so prices published later still show.
func TestDetailCache(t *testing.T) {
	read := func(name string) []byte {
		b, err := os.ReadFile(filepath.Join("..", "food2050", "testdata", name))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	good, empty := read("detail-2026-10.html"), read("week-empty-2026-12.html") // prices 9, 11, 15
	withPhoto := read("detail-with-photo-2026-10.html")
	noPrices := []byte(`<script>self.__next_f.push([1,"0:{\"__typename\":\"OutletMenuItemDish\",\"prices\":[],\"served\":{\"name\":\"Dessert\",\"imageUrl\":\"https://storage.googleapis.com/dish-images-prod/dessert\"}}\n"])</script>`)
	transport := &pages{requests: map[string]int{}, body: map[string][]byte{
		"/swapped": good, "/failing": empty, "/failing-other": empty, "/failing-old": empty, "/no-prices": noPrices, "/photo-gone": withPhoto,
	}}
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	u := func(path string) string { return "https://app.food2050.ch" + path }
	store.CacheDetail(u("/swapped"), menu.Detail{Prices: menu.Prices{Student: 1}, Dish: "Alt"})
	store.CacheDetail(u("/same"), menu.Detail{Prices: menu.Prices{Student: 2}, Dish: "Gleich"})
	store.CacheDetail(u("/failing"), menu.Detail{Prices: menu.Prices{Student: 3}, Dish: "Kaputt"})
	store.CacheDetail(u("/failing-other"), menu.Detail{Prices: menu.Prices{Student: 4}, Dish: "Anders"})
	store.CacheDetail(u("/failing-old"), menu.Detail{Prices: menu.Prices{Student: 5}}) // cached before names were kept
	store.CacheDetail(u("/photo-gone"), menu.Detail{Prices: menu.Prices{Student: 6}, Dish: "Neu", Photo: "https://storage.googleapis.com/dish-images-prod/old"})
	store.ForgetPhoto("https://storage.googleapis.com/dish-images-prod/old")

	const date, today = "2026-10-20", "2026-10-19"
	item := func(path, name string) food2050.Item {
		return food2050.Item{DetailURL: u(path), Dish: menu.Dish{Name: menu.Same(name)}}
	}
	items := map[string][]food2050.Item{
		date: {item("/swapped", "Neu"), item("/same", "Gleich"), item("/failing-other", "Neu"), item("/failing-old", "Neu"), item("/no-prices", "Dessert"), item("/photo-gone", "Neu")},
		// today's pages are fetched on every refresh
		today: {item("/failing", "Kaputt")},
	}
	r := &Refresher{Store: store, Food2050: food2050.New(&http.Client{Transport: transport}), Log: slog.New(slog.DiscardHandler)}
	r.addDetails(context.Background(), items, today, "2026-10-20x")

	prices, photos := map[string]float64{}, map[string]string{}
	for _, list := range items {
		for _, it := range list {
			prices[it.DetailURL[len("https://app.food2050.ch"):]] = it.Dish.Prices.Student
			photos[it.DetailURL[len("https://app.food2050.ch"):]] = it.Dish.Photo
		}
	}
	if photos["/no-prices"] == "" {
		t.Error("/no-prices: the page wasn't read (no photo)")
	}
	for path, want := range map[string]float64{
		"/swapped":       9, // fetched again: another dish than the one cached
		"/same":          2, // the cached dish, not fetched
		"/failing":       3, // failed: what was cached for this dish
		"/failing-other": 0, // failed: what was cached was for another dish
		"/failing-old":   5, // failed: cached before names were kept
		"/no-prices":     0,
		"/photo-gone":    9, // fetched again: its photo was deleted at the source
	} {
		if prices[path] != want {
			t.Errorf("%s: student price %v, want %v", path, prices[path], want)
		}
	}
	if n := transport.requests["/same"]; n != 0 {
		t.Errorf("/same fetched %d times, want 0", n)
	}
	got := [3]int32{r.details.fetched.Load(), r.details.cached.Load(), r.details.failed.Load()}
	if want := [3]int32{3, 1, 3}; got != want {
		t.Errorf("detail pages fetched, cached, failed: %v, want %v", got, want)
	}
	if d, _ := store.CachedDetail(u("/swapped")); d.Dish != "Neu" || d.Prices.Student != 9 {
		t.Errorf("/swapped cached as %+v", d)
	}
	if d, _ := store.CachedDetail(u("/failing")); d.Prices.Student != 3 {
		t.Errorf("/failing: cache overwritten with %+v", d)
	}
	if d, _ := store.CachedDetail(u("/photo-gone")); d.Recheck || d.Photo == "" {
		t.Errorf("/photo-gone cached as %+v, want the page's photo and no recheck", d)
	}
	if _, ok := store.CachedDetail(u("/no-prices")); ok {
		t.Error("a dish without prices was cached")
	}
}

// A page that had dishes for a week and suddenly comes back without any keeps the week's
// menus and counts as failed, so the source goes stale if it lasts: FOOD2050's CDN has served
// empty copies of full pages for an hour.
func TestSuddenlyEmptyPage(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	site := files{"/menu": "week-2026-10.html", "/other": "week-2026-10.html"}
	client := food2050.New(&http.Client{Transport: site})
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, zone)
	items, err := client.Week(context.Background(), "https://app.food2050.ch/menu", monday)
	if err != nil {
		t.Fatal(err)
	}
	for _, list := range items {
		for _, it := range list {
			store.CacheDetail(it.DetailURL, menu.Detail{Prices: menu.Prices{Student: 1}})
		}
	}
	var logs bytes.Buffer
	r := &Refresher{
		Catalog: &catalog.Catalog{Canteens: []catalog.Canteen{
			{ID: "a", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/menu", Meal: "lunch"}}},
			// Another canteen keeps its dishes, so the refresh has menus.
			{ID: "b", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/other", Meal: "lunch"}}},
		}},
		Store: store, Food2050: client, Zone: zone,
		Log: slog.New(slog.NewTextHandler(&logs, nil)),
	}
	r.refreshFood2050(context.Background(), monday)
	before := len(store.On("2026-10-26")["a"].Lunch.Dishes)
	if before == 0 {
		t.Fatal("the full page was not stored")
	}
	updated := store.Updated()["food2050"]
	if updated.IsZero() {
		t.Fatalf("the first refresh failed; log:\n%s", logs.String())
	}

	site["/menu"] = "week-empty-2026-12.html"
	r.refreshFood2050(context.Background(), monday)
	if got := len(store.On("2026-10-26")["a"].Lunch.Dishes); got != before {
		t.Errorf("after an empty answer: %d dishes, want the %d from before", got, before)
	}
	if !store.Updated()["food2050"].Equal(updated) {
		t.Error("an empty answer for a full week counted as a successful refresh")
	}
	if !strings.Contains(logs.String(), `msg="FOOD2050 page suddenly has no dishes, keeping previous menus" canteen=a meal=lunch week=2026-10-26`) {
		t.Errorf("no warning; log:\n%s", logs.String())
	}
	// The weeks without dishes before stay as they are: they are not failures.
	if strings.Contains(logs.String(), "week=2026-11-02") {
		t.Errorf("a week that had no dishes before counted as failed; log:\n%s", logs.String())
	}
}

// renamed answers like files, with every dish on the pages called name.
type renamed struct {
	files
	name string
}

func (r renamed) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := r.files.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	body, _ := io.ReadAll(resp.Body)
	for _, dish := range r.dishes(req.URL.Path) {
		body = regexp.MustCompile("(?i)"+regexp.QuoteMeta(dish)).ReplaceAll(body, []byte(r.name)) // the page has some in capitals
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	return resp, nil
}

// dishes are the names of the dishes on a page, as they stand in its data.
func (r renamed) dishes(path string) (names []string) {
	client := food2050.New(&http.Client{Transport: r.files})
	items, _ := client.Week(context.Background(), "https://app.food2050.ch"+path, time.Date(2026, 10, 26, 0, 0, 0, 0, time.UTC))
	for _, list := range items {
		for _, it := range list {
			names = append(names, it.Dish.Name.DE)
		}
	}
	return names
}

// A canteen that lists "Geschlossen" as its dish serves nothing that day. Its page did load, so that
// is no empty page, whose menus from before would stay.
func TestClosedDay(t *testing.T) {
	site := files{"/a": "week-2026-10.html"}
	r := newTestRefresher(t, site)
	r.Catalog = &catalog.Catalog{Canteens: []catalog.Canteen{
		{ID: "a", Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/a", Meal: "lunch"}}},
	}}
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, r.Zone)
	r.refreshFood2050(context.Background(), monday)
	if len(r.Store.On("2026-10-26")["a"].Lunch.Dishes) == 0 {
		t.Fatal("the menus weren't stored")
	}
	r.Food2050 = food2050.New(&http.Client{Transport: renamed{site, "Geschlossen"}})
	r.refreshFood2050(context.Background(), monday)
	if day, ok := r.Store.On("2026-10-26")["a"]; ok {
		t.Errorf("closed, but serves %+v", day.Lunch.Dishes)
	}
	if got := r.run.Pages; len(got) != 1 || got[0].Result != monitor.PageOK || r.run.Food2050 != "" {
		t.Errorf("pages %+v, error %q; want the page to count as loaded", got, r.run.Food2050)
	}
}

// newTestRefresher has three canteens on FOOD2050, whose pages come from site, and an empty
// store.
func newTestRefresher(t *testing.T, site files) *Refresher {
	t.Helper()
	zone, _ := time.LoadLocation("Europe/Zurich")
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), zone)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: site}
	var canteens []catalog.Canteen
	for _, id := range []string{"a", "b", "c"} {
		canteens = append(canteens, catalog.Canteen{ID: id, Lunch: "11:00-14:00", Food2050: []catalog.Food2050Page{{URL: "https://app.food2050.ch/" + id, Meal: "lunch"}}})
	}
	canteens = append(canteens, catalog.Canteen{ID: "only-eth", ETH: 9})
	return &Refresher{Catalog: &catalog.Catalog{Canteens: canteens}, Store: store, Monitor: mon, Zone: zone,
		ETH: eth.New(client, "https://eth.example"), Food2050: food2050.New(client), Log: slog.New(slog.DiscardHandler)}
}

// Fetching one canteen again leaves the others alone, and once the last one that failed has
// loaded, FOOD2050 counts as updated: as of the refresh of everything, not later.
func TestFetchOnlyWhatFailed(t *testing.T) {
	site := files{"/a": "week-2026-10.html"}
	r := newTestRefresher(t, site)
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, r.Zone)
	fetch := func(run monitor.Run) monitor.Run {
		r.run = run
		r.refreshFood2050(context.Background(), monday)
		return r.run
	}
	fetch(monitor.Run{}) // b and c fail
	full := r.lastFull
	if _, ok := r.Store.Updated()["food2050"]; ok {
		t.Fatal("updated although two canteens failed")
	}
	dishes := len(r.Store.On("2026-10-26")["a"].Lunch.Dishes)

	site["/b"], site["/c"] = "week-2026-10.html", "week-2026-10.html"
	delete(site, "/a") // asking for it now would fail
	run := fetch(monitor.Run{Manual: true, Only: []string{"b"}})
	if len(run.Pages) != 1 || run.Pages[0] != (monitor.Page{Canteen: "b", Meal: "lunch", Result: monitor.PageOK}) {
		t.Errorf("pages of a refresh of b: %+v", run.Pages)
	}
	if len(r.Store.On("2026-10-26")["b"].Lunch.Dishes) == 0 || len(r.Store.On("2026-10-26")["a"].Lunch.Dishes) != dishes {
		t.Error("b was not stored, or a changed")
	}
	if _, ok := r.Store.Updated()["food2050"]; ok {
		t.Error("updated although c still fails")
	}
	fetch(monitor.Run{Manual: true, Only: []string{"c"}})
	if at := r.Store.Updated()["food2050"]; !at.Equal(full) {
		t.Errorf("updated %v, want the refresh of everything, %v", at, full)
	}
}

// A canteen without any menus, fetched alone, is empty rather than a broken source; and
// fetching it again and again by hand doesn't make it look empty for hours.
func TestFetchEmptyCanteen(t *testing.T) {
	r := newTestRefresher(t, files{"/a": "week-empty-2026-12.html"})
	for range emptyAfter + 1 {
		r.run = monitor.Run{Manual: true, Only: []string{"a"}}
		r.refreshFood2050(context.Background(), time.Date(2026, 10, 26, 0, 0, 0, 0, r.Zone))
	}
	if r.run.Food2050 != "" || len(r.run.Pages) != 1 || r.run.Pages[0].Result != monitor.PageEmpty {
		t.Errorf("run: %+v", r.run)
	}
	if e := r.Store.Empty(); len(e) != 0 {
		t.Errorf("listed as empty: %v", e)
	}
}

// A start fetches the menus only if those of some canteen are older than an hour, or not there
// yet; else the next refresh is the one on the timer.
func TestRunStart(t *testing.T) {
	all := []string{"a", "b", "c", "only-eth"}
	for name, tc := range map[string]struct {
		fetched []string      // the canteens fetched before
		ago     time.Duration // how long before the start
		oldA    time.Duration // the same for canteen a, if it isn't 0
		atStart int
	}{
		"first start":               {nil, 0, 0, 1},
		"fetched just now":          {all, time.Minute, 0, 0},
		"fetched 59 minutes ago":    {all, 59 * time.Minute, 0, 0},
		"fetched an hour ago":       {all, time.Hour, 0, 1},
		"one fetched longer ago":    {all, time.Minute, 2 * time.Hour, 1},
		"a canteen new to the list": {all[1:], time.Minute, 0, 1},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r := newTestRefresher(t, files{}) // every request fails
				time.Sleep(time.Until(time.Date(2026, 10, 26, 10, 15, 0, 0, r.Zone)))
				for _, id := range tc.fetched {
					r.Store.MarkFetched(id, time.Now().Add(-tc.ago))
				}
				if tc.oldA != 0 {
					r.Store.MarkFetched("a", time.Now().Add(-tc.oldA))
				}
				ctx, cancel := context.WithCancel(context.Background())
				done := make(chan struct{})
				go func() { r.Run(ctx); close(done) }()
				time.Sleep(30 * time.Minute)
				if n := len(r.Monitor.Snapshot().Runs); n != tc.atStart {
					t.Errorf("%d refreshes at the start, want %d", n, tc.atStart)
				}
				time.Sleep(30 * time.Minute) // past 11:00
				if n := len(r.Monitor.Snapshot().Runs); n != tc.atStart+1 {
					t.Errorf("%d refreshes after the full hour, want %d", n, tc.atStart+1)
				}
				cancel()
				<-done
			})
		})
	}
}

// Each canteen's menus are as of the start of the last refresh that loaded them: after fetching
// the canteens one by one, the oldest of these counts. One that fails keeps its time.
func TestOldestFetch(t *testing.T) {
	site := files{"/a": "week-2026-10.html", "/b": "week-2026-10.html", "/c": "week-2026-10.html"}
	r := newTestRefresher(t, site)
	r.Catalog.Canteens = r.Catalog.Canteens[:3] // those on FOOD2050
	monday := time.Date(2026, 10, 26, 0, 0, 0, 0, r.Zone)
	at := func(minutes int) time.Time { return monday.Add(time.Duration(minutes) * time.Minute) }
	for _, step := range []struct {
		only    []string
		failing string
		minute  int
		want    int
		known   bool
	}{
		{only: []string{"a"}, minute: 1, want: 1},
		{only: nil, minute: 2, want: 2, known: true},
		{only: []string{"a"}, minute: 3, want: 2, known: true},
		{only: []string{"c"}, minute: 4, want: 2, known: true},
		{only: []string{"b"}, minute: 5, want: 3, known: true}, // each once: the first of them
		{only: nil, failing: "/c", minute: 6, want: 4, known: true},
		{only: nil, minute: 7, want: 7, known: true},
	} {
		saved := site[step.failing]
		delete(site, step.failing)
		r.run = monitor.Run{Start: at(step.minute), Manual: true, Only: step.only}
		r.refreshFood2050(context.Background(), monday)
		if step.failing != "" {
			site[step.failing] = saved
		}
		if oldest, known := r.Store.OldestFetch(r.Catalog.Sources()); !oldest.Equal(at(step.want)) || known != step.known {
			t.Errorf("minute %d: the oldest is of %v (known: %v), want minute %d (%v)", step.minute, oldest.Sub(monday), known, step.want, step.known)
		}
	}
}

// Fetch starts one refresh at a time through Run, and records it as started by hand.
func TestFetch(t *testing.T) {
	r := newTestRefresher(t, files{}) // every request fails
	for _, target := range []string{"nowhere", "only-eth"} {
		if err := r.Fetch([]string{target}); err == nil || errors.Is(err, ErrBusy) {
			t.Errorf("Fetch(%s): %v", target, err)
		}
	}
	if r.Busy() {
		t.Fatal("busy before anything was asked for")
	}
	if err := r.Fetch([]string{"b", monitor.TargetETH}); err != nil || !r.Busy() {
		t.Fatalf("Fetch: %v, busy %v", err, r.Busy())
	}
	if err := r.Fetch(nil); !errors.Is(err, ErrBusy) {
		t.Errorf("a second Fetch: %v, want ErrBusy", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.Run(ctx); close(done) }()
	for end := time.Now().Add(20 * time.Second); r.Busy() || len(r.Monitor.Snapshot().Runs) < 2; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the refreshes didn't finish")
		}
	}
	cancel()
	<-done
	runs := r.Monitor.Snapshot().Runs
	if first := runs[0]; first.Manual || len(first.Pages) != 3 || first.ETH == "" {
		t.Errorf("the first refresh: %+v", first)
	}
	if by := runs[1]; !by.Manual || len(by.Pages) != 1 || by.Pages[0].Canteen != "b" || by.ETH == "" {
		t.Errorf("the one asked for: %+v", by)
	}
}

// fakeSite is FOOD2050 with canteen a, whose dishes all show the photo named photo, and canteen
// b without menus; and the photos' host, where only the photos in exist are. Each answer takes
// a second.
type fakeSite struct {
	week, empty, detail []byte // detail shows oldPhoto

	mu     sync.Mutex
	photo  string
	exist  map[string]bool
	weekly map[string]int // requests for each canteen's menu page
}

const oldPhoto = "https://storage.googleapis.com/dish-images-prod/old"

func (f *fakeSite) RoundTrip(r *http.Request) (*http.Response, error) {
	time.Sleep(time.Second)
	f.mu.Lock()
	defer f.mu.Unlock()
	status, body := http.StatusOK, []byte(nil)
	switch path := r.URL.Path; {
	case path == "/a":
		f.weekly[path]++
		body = f.week
	case path == "/b":
		f.weekly[path]++
		body = f.empty
	case r.URL.Host == "storage.googleapis.com":
		if !f.exist[r.URL.String()] {
			status = http.StatusNotFound
			break
		}
		var b bytes.Buffer
		_ = jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, 600, 400)), nil)
		body = b.Bytes()
	default:
		body = bytes.ReplaceAll(f.detail, []byte(oldPhoto), []byte(f.photo))
	}
	return &http.Response{StatusCode: status, Status: fmt.Sprint(status, " ", http.StatusText(status)), Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// set changes the photo that a's dishes show, and which photos exist.
func (f *fakeSite) set(photo string, exist ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.photo, f.exist = photo, map[string]bool{}
	for _, url := range exist {
		f.exist[url] = true
	}
}

func (f *fakeSite) asked(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.weekly[path]
}

// A photo its canteen has deleted has that canteen's menus fetched again at once, so the dish
// gets its new photo without waiting for the next refresh. A menu that goes on naming a deleted
// photo doesn't have it fetched again and again.
func TestPhotoGone(t *testing.T) {
	read := func(name string) []byte {
		b, err := os.ReadFile(filepath.Join("..", "food2050", "testdata", name))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	withPhoto := read("detail-with-photo-2026-10.html")
	original := regexp.MustCompile(`https://storage\.googleapis\.com/dish-images-prod/[^"\\]+`).Find(withPhoto)
	if original == nil {
		t.Fatal("the dish page has no photo")
	}
	const newPhoto, newerPhoto = "https://storage.googleapis.com/dish-images-prod/new", "https://storage.googleapis.com/dish-images-prod/newer"

	synctest.Test(t, func(t *testing.T) {
		site := &fakeSite{week: read("week-2026-10.html"), empty: read("week-empty-2026-12.html"),
			detail: bytes.ReplaceAll(withPhoto, original, []byte(oldPhoto)), weekly: map[string]int{}}
		site.set(oldPhoto, oldPhoto)
		r := newTestRefresher(t, nil)
		client := &http.Client{Transport: site}
		r.Food2050 = food2050.New(client)
		r.Catalog.Canteens = r.Catalog.Canteens[:2] // a and b
		r.Photos = &photos.Handler{Dir: t.TempDir(), Lookup: r.Store.PhotoURL, HTTP: client, Allowed: []string{food2050.PhotoURL}, Gone: r.PhotoGone}
		photoStatus := func(url string) int {
			req := httptest.NewRequest(http.MethodGet, "/photos/x.jpg", nil)
			req.SetPathValue("file", menu.PhotoKey(url)+".jpg")
			w := httptest.NewRecorder()
			r.Photos.ServeHTTP(w, req)
			return w.Code
		}
		shown := func() string { return r.Store.On("2026-10-26")["a"].Lunch.Dishes[0].Photo }

		// A quarter past ten: the next refresh on the timer is at 11.
		time.Sleep(time.Until(time.Date(2026, 10, 26, 10, 15, 0, 0, r.Zone)))
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() { r.Run(ctx); close(done) }()
		settle := func() { time.Sleep(3 * time.Minute) }
		settle()
		if got := shown(); got != oldPhoto {
			t.Fatalf("the dish shows %q at first", got)
		}
		a, b, runs := site.asked("/a"), site.asked("/b"), len(r.Monitor.Snapshot().Runs)

		// The canteen replaces the photo.
		site.set(newPhoto, newPhoto)
		if code := photoStatus(oldPhoto); code != http.StatusBadGateway {
			t.Errorf("the deleted photo: status %d", code)
		}
		settle()
		if got := shown(); got != newPhoto {
			t.Errorf("after the photo was replaced, the dish shows %q", got)
		}
		if code := photoStatus(newPhoto); code != http.StatusOK {
			t.Errorf("the new photo: status %d", code)
		}
		if site.asked("/a") == a || site.asked("/b") != b {
			t.Errorf("fetched a %d times and b %d times again, want only a", site.asked("/a")-a, site.asked("/b")-b)
		}
		history := r.Monitor.Snapshot().Runs
		if len(history) != runs+1 {
			t.Fatalf("%d refreshes, want one more than %d", len(history), runs)
		}
		if run := history[runs]; !run.Photo || run.Manual || fmt.Sprint(run.Only) != "[a]" {
			t.Errorf("the refresh for the photo: %+v", run)
		}

		// The next one is deleted too, but the menu goes on naming it: one more try, not one for
		// every download that fails.
		site.set(newerPhoto)
		r.Store.ForgetPhoto(newPhoto)
		if err := r.Fetch([]string{"a"}); err != nil {
			t.Fatal(err)
		}
		settle()
		a = site.asked("/a")
		photoStatus(newerPhoto)
		settle()
		once := site.asked("/a") - a
		if once == 0 {
			t.Error("the second deleted photo didn't have the menus fetched again")
		}
		for range 3 {
			time.Sleep(5 * time.Minute) // until the photo handler tries again
			photoStatus(newerPhoto)
		}
		settle()
		if again := site.asked("/a") - a; again != once {
			t.Errorf("a menu that still names a deleted photo: %d requests, want %d", again, once)
		}
		if now := time.Now().In(r.Zone); now.Hour() != 10 {
			t.Fatalf("the test ran into the refresh at 11: it is %s", now.Format(time.TimeOnly))
		}

		// While a refresh runs, the next one waits for it.
		site.set(newPhoto, newPhoto)
		r.Store.Replace("a", "2026-10-26", "2026-10-26", map[string]menu.Day{"2026-10-26": {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup"), Photo: oldPhoto + "-2"}}}}})
		if err := r.Fetch([]string{"b"}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(500 * time.Millisecond)
		if !r.Busy() {
			t.Fatal("no refresh is running")
		}
		runs = len(r.Monitor.Snapshot().Runs)
		r.PhotoGone(oldPhoto + "-2")
		settle()
		if history := r.Monitor.Snapshot().Runs; len(history) != runs+2 || !history[runs+1].Photo {
			t.Errorf("%d refreshes after a photo was deleted during one, want %d", len(history), runs+2)
		}
		// Photos on no menu any more are forgotten.
		if len(r.gone) != 0 {
			t.Errorf("still remembered: %v", r.gone)
		}

		// A photo on no menu, or of a canteen that isn't on FOOD2050, starts nothing.
		r.Store.Replace("only-eth", "2026-10-26", "2026-10-26", map[string]menu.Day{"2026-10-26": {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup"), Photo: "https://eth.example/images/1"}}}}})
		r.PhotoGone("https://eth.example/images/1")
		r.PhotoGone("https://storage.googleapis.com/dish-images-prod/unknown")
		if list := r.toRefetch(); len(list) != 0 {
			t.Errorf("to fetch again: %v", list)
		}
		cancel()
		<-done
	})
}

// Past days that can't be archived (the disk is full, say) stay in the store, in menus.json too,
// until they are.
func TestArchiveFails(t *testing.T) {
	r := newTestRefresher(t, files{}) // every request fails
	dir := t.TempDir()
	r.Archive = &archive.Archive{Dir: filepath.Join(dir, "archive")}
	const past = "2026-10-20"
	r.Store.Replace("a", past, past, map[string]menu.Day{past: {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}})

	if err := os.WriteFile(r.Archive.Dir, nil, 0o644); err != nil { // in the way of the folder
		t.Fatal(err)
	}
	r.Once(context.Background())
	if len(r.Store.On(past)) != 1 {
		t.Error("the day that wasn't archived is gone from the store")
	}
	if err := os.Remove(r.Archive.Dir); err != nil {
		t.Fatal(err)
	}
	r.Once(context.Background())
	if day, err := r.Archive.Day(past); err != nil || len(day["a"].Lunch.Dishes) != 1 {
		t.Errorf("the day isn't archived by the next refresh: %+v, %v", day, err)
	}
	if len(r.Store.On(past)) != 0 {
		t.Error("the archived day is still in the store")
	}
}

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// read has the refresher read its sources through f.
func (r *Refresher) read(f transport) {
	client := &http.Client{Transport: f}
	r.ETH, r.Food2050, r.SV = eth.New(client, "https://eth.example"), food2050.New(client), sv.New(client)
}

// A panic while reading a source, or anywhere else in a refresh, is logged and fails only what
// panicked: the server goes on with the menus it had, and refreshes again.
func TestPanic(t *testing.T) {
	site := files{"/a": "week-2026-10.html", "/b": "week-2026-10.html", "/c": "week-2026-10.html"}
	for name, panics := range map[string]func(path string) bool{
		"menu page":       func(path string) bool { return path == "/a" },
		"dish page":       func(path string) bool { return len(path) > 2 && path != "/weeklyrotas" },
		"ETH":             func(path string) bool { return path == "/weeklyrotas" },
		"after the menus": func(string) bool { return false },
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var logs bytes.Buffer
				r := newTestRefresher(t, nil)
				r.Log = slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelError}))
				time.Sleep(time.Until(time.Date(2026, 10, 26, 10, 15, 0, 0, r.Zone)))
				r.read(site.RoundTrip)
				r.Once(context.Background())
				dishes := len(r.Store.On("2026-10-26")["a"].Lunch.Dishes)
				if dishes == 0 || logs.Len() > 0 {
					t.Fatalf("%d dishes after the first refresh; log:\n%s", dishes, logs.String())
				}

				r.read(func(req *http.Request) (*http.Response, error) {
					if panics(req.URL.Path) {
						panic("parser bug")
					}
					return site.RoundTrip(req)
				})
				if name == "after the menus" {
					r.Photos = &photos.Handler{Dir: t.TempDir(), Lookup: func(string) (string, bool) { panic("parser bug") }}
					if err := os.WriteFile(filepath.Join(r.Photos.Dir, "aa.jpg"), nil, 0o644); err != nil {
						t.Fatal(err)
					}
				}
				time.Sleep(time.Hour)
				r.Once(context.Background())
				if out := logs.String(); !strings.Contains(out, "level=ERROR") || !strings.Contains(out, `err="parser bug"`) || !strings.Contains(out, "refresh_test.go") {
					t.Errorf("the panic isn't logged with its stack; log:\n%s", out)
				}
				if got := len(r.Store.On("2026-10-26")["a"].Lunch.Dishes); got != dishes {
					t.Errorf("%d dishes after the panic, want the %d from before", got, dishes)
				}
				if r.Busy() {
					t.Error("still busy after the panic")
				}

				r.read(site.RoundTrip)
				r.Photos = nil
				time.Sleep(time.Hour)
				r.Once(context.Background())
				if at := r.Store.Updated()["food2050"]; !at.Equal(time.Now()) {
					t.Errorf("FOOD2050 last updated at %s, want by the refresh after the panic", at)
				}
			})
		})
	}
}

// Stopping the server during a refresh is no failure of the sources.
func TestStoppedRefresh(t *testing.T) {
	for _, at := range []string{"weeklyrotas", "a", "b"} {
		t.Run(at, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var logs bytes.Buffer
				r := newTestRefresher(t, nil)
				r.Log = slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
				time.Sleep(time.Until(time.Date(2026, 10, 26, 10, 15, 0, 0, r.Zone)))
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				r.read(func(req *http.Request) (*http.Response, error) {
					if req.URL.Path == "/"+at {
						cancel()
					}
					if err := req.Context().Err(); err != nil {
						return nil, err
					}
					if req.URL.Path == "/weeklyrotas" {
						body, err := os.ReadFile("../eth/testdata/rotas-" + req.URL.Query().Get("lang") + ".json")
						return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(bytes.ReplaceAll(body, []byte("2026-10-1"), []byte("2026-10-2")))), Request: req}, err
					}
					return files{"/a": "week-empty-2026-12.html"}.RoundTrip(req)
				})
				r.Once(ctx)
				if strings.Contains(logs.String(), "refresh failed") {
					t.Errorf("stopping counts as a failure; log:\n%s", logs.String())
				}
			})
		})
	}
}

// Each allergen name that isn't known is noted for the admin page and logged once, whoever uses it and
// however many dishes have it; the dishes keep it. Without the notes, it is logged at every refresh.
func TestUnknownAllergens(t *testing.T) {
	r := newTestRefresher(t, nil)
	var logs bytes.Buffer
	r.Log = slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
	today := time.Now().In(r.Zone)
	r.read(func(req *http.Request) (*http.Response, error) {
		var body string
		if req.URL.Path == "/weeklyrotas" {
			const line = `{"name":"HOME","meal":{"line-id":%d,"name":"Soup","allergen-array":[{"desc":"Ei"},{"desc":"Zimt"}]}}`
			body = fmt.Sprintf(`{"weekly-rota-array":[{"facility-id":9,"valid-from":"2000-01-01","valid-to":"2999-01-01","day-of-week-array":[{"day-of-week-code":%d,"opening-hour-array":[{"meal-time-array":[{"name":"Lunch","line-array":[`+line+","+line+`]}]}]}]}]}`,
				(int(today.Weekday())+6)%7+1, 1, 2)
		} else {
			const item = `{"id":"%d","served":{"name":"Curry","allergens":[{"externalId":"milk"},{"externalId":"histamine"},{"externalId":"zimt"}]}}`
			rows, _ := json.Marshal([]any{1, fmt.Sprintf(`1:{"__typename":"OutletMenuChannelCalendarRangeDay","from":{"dateLocal":"%sT00:00:00"},"menuItems":[`+item+","+item+"]}\n", today.Format(time.DateOnly), 1, 2)})
			body = "<script>self.__next_f.push(" + string(rows) + ")</script>"
		}
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})
	names, err := menu.OpenAllergenNames(filepath.Join(t.TempDir(), "allergens.json"))
	if err != nil {
		t.Fatal(err)
	}
	r.Allergens = names
	r.Once(context.Background())
	r.Once(context.Background())
	if n := strings.Count(logs.String(), "unknown allergen"); n != 1 || len(names.List()) != 1 {
		t.Errorf("%d warnings and %d names, want one of each; log:\n%s", n, len(names.List()), logs.String())
	}
	if got := names.List()[0]; got.Name != "Zimt" || got.Source != "ETH" || got.Canteen != "only-eth" || got.Dish != "Soup" || !got.Open {
		t.Errorf("noted: %+v", got)
	}
	if got := r.Store.On(today.Format(time.DateOnly))["a"].Lunch.Dishes[0].UnknownAllergens; fmt.Sprint(got) != "[zimt]" {
		t.Errorf("the dish's other names: %v", got)
	}
	r.Allergens = nil
	logs.Reset()
	for refresh := 1; refresh <= 2; refresh++ {
		r.Once(context.Background())
		for _, want := range []string{"source=ETH name=Zimt canteen=only-eth dish=Soup", "source=FOOD2050 name=zimt canteen=a dish=Curry"} {
			if n := strings.Count(logs.String(), want); n != refresh {
				t.Errorf("%d warnings %q after %d refreshes; log:\n%s", n, want, refresh, logs.String())
			}
		}
		if n := strings.Count(logs.String(), "unknown allergen"); n != 2*refresh {
			t.Errorf("%d warnings about allergens after %d refreshes, want %d", n, refresh, 2*refresh)
		}
	}
	if got := r.Store.On(today.Format(time.DateOnly))["only-eth"].Lunch.Dishes[0].Allergens; fmt.Sprint(got) != "[eggs]" {
		t.Errorf("allergens shown: %v, want the known one", got)
	}
}
