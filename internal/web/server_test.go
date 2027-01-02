package web

import (
	"encoding/json"
	"fmt"
	"html"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/admin"
	"mensaplan/internal/archive"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/script"
)

func TestPastDayRedirects(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Zone: zone, Store: store}
	today := time.Now().In(zone).Format(time.DateOnly)
	location := func() string {
		w := httptest.NewRecorder()
		s.home(w, httptest.NewRequest("GET", "/?day=2020-01-06&meal=dinner", nil))
		if w.Code != http.StatusFound {
			t.Fatalf("status = %d, want %d", w.Code, http.StatusFound)
		}
		return w.Header().Get("Location")
	}

	// No menus today: drop the day, so the page shows the next day with menus.
	if got, want := location(), "/?meal=dinner"; got != want {
		t.Errorf("without menus today: Location = %q, want %q", got, want)
	}

	// Menus today: go to today.
	store.Replace("a", today, today, map[string]menu.Day{
		today: {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}},
	})
	if got, want := location(), "/?day="+today+"&meal=dinner"; got != want {
		t.Errorf("with menus today: Location = %q, want %q", got, want)
	}
}

// The page must be the same for every visitor, whatever their browser sends, since Cloudflare
// keeps one copy of it for everyone; redirects must not be kept at all.
func TestPageIsSharedCache(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	get := func(target, acceptLanguage string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Header.Set("Accept-Language", acceptLanguage)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	en, de := get("/", "en-US,en;q=0.9"), get("/", "de-CH,de;q=0.9")
	if en.Code != http.StatusOK {
		t.Fatalf("status = %d", en.Code)
	}
	if !strings.Contains(de.Body.String(), `<html lang="en">`) {
		t.Error(`a German browser didn't get <html lang="en">`)
	}
	if en.Body.String() != de.Body.String() {
		t.Error("the page differs by Accept-Language")
	}
	if got := de.Header().Get("CDN-Cache-Control"); got != "max-age=60" {
		t.Errorf("page: CDN-Cache-Control = %q", got)
	}
	if got := de.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("page: Cache-Control = %q", got)
	}

	redirect := get("/?day=2020-01-06", "")
	if redirect.Code != http.StatusFound {
		t.Fatalf("past day: status = %d", redirect.Code)
	}
	if got := redirect.Header().Get("Location"); strings.Contains(got, "was=") {
		t.Errorf("a link to a day moves on to %s, naming the day as only one to a dish does", got)
	}
	if got := get("/?day=2020-01-06&meal=lunch&dish=0a1b2c3d", "").Header().Get("Location"); !strings.Contains(got, "was=2020-01-06") || !strings.Contains(got, "dish=0a1b2c3d") {
		t.Errorf("a shared dish of a past day moves on to %s, want the dish and the day it was for", got)
	}
	if got := redirect.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("redirect: Cache-Control = %q", got)
	}
	if got := redirect.Header().Get("CDN-Cache-Control"); got != "" {
		t.Errorf("redirect: CDN-Cache-Control = %q", got)
	}

	// Without an admin handler there is no admin page; with one, it gets /admin and below,
	// with the security headers.
	if w := get("/admin", ""); w.Code != http.StatusNotFound {
		t.Errorf("/admin without an admin handler: status %d", w.Code)
	}
	var asked []string
	h = (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(),
		Admin: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { asked = append(asked, r.URL.Path) })}).Handler()
	for _, path := range []string{"/admin", "/admin/admin.css", "/administrator"} {
		if w := get(path, ""); path != "/administrator" && w.Header().Get("Content-Security-Policy") == "" {
			t.Errorf("%s: no content security policy", path)
		}
	}
	if want := "[/admin /admin/admin.css]"; fmt.Sprint(asked) != want {
		t.Errorf("admin handler asked for %v, want %s", asked, want)
	}
	// Its buttons POST below /admin.
	posted := httptest.NewRecorder()
	h.ServeHTTP(posted, httptest.NewRequest(http.MethodPost, "/admin/refresh", nil))
	if got := asked[len(asked)-1]; got != "/admin/refresh" {
		t.Errorf("POST /admin/refresh didn't reach the admin handler: status %d", posted.Code)
	}

	// Usage reports: without a stats handler the page neither sends them nor offers the
	// setting, and /api/stats doesn't exist; with one, both are there, and the page's hash
	// differs, so saved offline copies are replaced.
	plain := get("/", "").Body.String()
	if strings.Contains(plain, "data-stats") || strings.Contains(plain, `data-setting="stats"`) {
		t.Error("the page sends usage reports without a stats handler")
	}
	r := httptest.NewRequest("POST", "/api/stats", strings.NewReader("{}"))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound && w.Code != http.StatusMethodNotAllowed {
		t.Errorf("/api/stats without a stats handler: status %d", w.Code)
	}
	reported := 0
	h = (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(),
		Stats: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reported++ })}).Handler()
	withStats := get("/", "").Body.String()
	if !strings.Contains(withStats, `data-stats="on"`) || !strings.Contains(withStats, `data-setting="stats" data-default="on"`) {
		t.Error("with a stats handler, the page doesn't send reports or offer the setting")
	}
	hash := regexp.MustCompile(`data-hash="([0-9a-f]+)"`)
	if hash.FindString(plain) == hash.FindString(withStats) {
		t.Error("the page's hash doesn't change with usage reports")
	}
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/stats", strings.NewReader("{}")))
	if reported != 1 {
		t.Errorf("stats handler asked %d times, want 1", reported)
	}
}

func TestSiteURL(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "evil.example"
	if got := (&Server{Domain: "mensa.miszori.dev"}).siteURL(r); got != "https://mensa.miszori.dev" {
		t.Errorf("with a domain: %q", got)
	}
	if got := (&Server{}).siteURL(r); got != "http://evil.example" {
		t.Errorf("without a domain: %q", got)
	}
}

// /healthz lists sources that haven't refreshed lately as "stale", and menu pages without
// dishes as "empty". Both are [] when all is well, so a monitor can look for that.
func TestHealth(t *testing.T) {
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Store: store, StaleAfter: 6 * time.Hour}
	health := func() map[string]any {
		w := httptest.NewRecorder()
		s.health(w, httptest.NewRequest("GET", "/healthz", nil))
		var out map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	store.MarkUpdated("eth", time.Now())
	store.MarkUpdated("food2050", time.Now().Add(-7*time.Hour))
	got := health()
	if fmt.Sprint(got["stale"]) != "[food2050]" || fmt.Sprint(got["empty"]) != "[]" {
		t.Errorf("stale = %v, empty = %v; want [food2050] and []", got["stale"], got["empty"])
	}
	if !strings.Contains(fmt.Sprint(health()), "empty:[]") {
		t.Errorf("empty must be [], not null: %v", got)
	}

	store.MarkUpdated("food2050", time.Now())
	store.SetEmpty([]string{"uzh-obere-mensa/lunch"})
	got = health()
	if fmt.Sprint(got["stale"]) != "[]" || fmt.Sprint(got["empty"]) != "[uzh-obere-mensa/lunch]" {
		t.Errorf("stale = %v, empty = %v; want [] and [uzh-obere-mensa/lunch]", got["stale"], got["empty"])
	}
}

// The footer says when the canteen that was last fetched the longest ago was, and /api/days the
// same in Unix time. A canteen whose own time isn't known goes by its source's.
func TestLastFetch(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	check := func(when, footer, unix string) {
		t.Helper()
		page, days := httptest.NewRecorder(), httptest.NewRecorder()
		h.ServeHTTP(page, httptest.NewRequest("GET", "/", nil))
		h.ServeHTTP(days, httptest.NewRequest("GET", "/api/days", nil))
		if !strings.Contains(page.Body.String(), `<span lang="en">Menus last updated: `+footer+`</span>`) {
			t.Errorf("%s: the footer doesn't say %q", when, footer)
		}
		if got := days.Header().Get("X-Mensaplan-Updated"); got != unix {
			t.Errorf("%s: X-Mensaplan-Updated = %q, want %q", when, got, unix)
		}
	}
	at := func(clock int) time.Time { return time.Date(2026, 12, 24, clock, 0, 0, 0, zone) }
	unix := func(clock int) string { return strconv.FormatInt(at(clock).Unix(), 10) }
	check("at first", "not yet", "")
	store.MarkUpdated("eth", at(9))
	store.MarkUpdated("food2050", at(8))
	check("only the sources' times", "24.12.2026 08:00", unix(8))
	for _, c := range cat.Canteens {
		store.MarkFetched(c.ID, at(10))
	}
	check("all fetched", "24.12.2026 10:00", unix(10))
	for i, c := range cat.Canteens {
		check("one by one", "24.12.2026 10:00", unix(10))
		store.MarkFetched(c.ID, at(11+min(i, 1)))
	}
	check("each fetched", "24.12.2026 11:00", unix(11))
}

// /api/days lists each offered day's hash, the same as on the day's page, and a day's hash
// changes when its menus do, also when only a photo arrives (sources publish some photos only
// on the day), while the other days' stay.
func TestDayHashes(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	canteen := cat.Canteens[0].ID
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		return w
	}
	hashes := func() map[string]string {
		w := get("/api/days")
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("Cache-Control = %q, want no-store", got)
		}
		// The version the pages link their script with (see versionOf in sw.js).
		if v := w.Header().Get("X-Mensaplan-Version"); v == "" || !strings.Contains(get("/").Body.String(), "/static/app.js?v="+v+`"`) {
			t.Errorf("X-Mensaplan-Version = %q, not the one the page uses", v)
		}
		var out map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	now := time.Now().In(zone)
	today, tomorrow := now.Format(time.DateOnly), now.AddDate(0, 0, 1).Format(time.DateOnly)
	setMenus := func(photo string) {
		dish := func(name string) menu.Day {
			return menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same(name), Photo: photo}}}}
		}
		store.Replace(canteen, today, tomorrow, map[string]menu.Day{today: dish("Soup"), tomorrow: dish("Pasta")})
	}

	setMenus("")
	before := hashes()
	if len(before) != 2 || before[today] == "" || before[tomorrow] == "" || before[today] == before[tomorrow] {
		t.Fatalf("hashes = %v, want two different ones for %s and %s", before, today, tomorrow)
	}
	for day, hash := range before {
		if page := get("/?day=" + day).Body.String(); !strings.Contains(page, `data-hash="`+hash+`"`) {
			t.Errorf("the page of %s doesn't have data-hash=%q", day, hash)
		}
	}
	// Shown in place of a day without menus, with a notice, it is the same day (see menusHash).
	if page := get("/?day=2099-01-01").Body.String(); !strings.Contains(page, "No menus for") || !strings.Contains(page, `data-hash="`+before[tomorrow]+`"`) {
		t.Errorf("shown in place of a day without menus, %s doesn't have data-hash=%q", tomorrow, before[tomorrow])
	}
	if again := hashes(); again[today] != before[today] {
		t.Errorf("the hash changed without a change to the menus: %s, then %s", before[today], again[today])
	}

	// A photo arrives for today's dish only.
	store.Replace(canteen, today, today, map[string]menu.Day{today: {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup"), Photo: "https://example.com/soup.jpg"}}}}})
	after := hashes()
	if after[today] == before[today] {
		t.Error("today's hash stayed the same when its dish got a photo")
	}
	if after[tomorrow] != before[tomorrow] {
		t.Error("tomorrow's hash changed, though its menus didn't")
	}
}

// The hashes are kept between requests, and worked out again when the menus change (a pruned day
// included) or the next day begins.
func TestDayHashesKept(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}
	s.Handler()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, zone)
	const today, tomorrow = "2026-12-14", "2026-12-15"
	day := func(name string) menu.Day {
		return menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same(name)}}}}
	}
	replace := func(name string) {
		store.Replace(cat.Canteens[0].ID, today, tomorrow, map[string]menu.Day{today: day(name), tomorrow: day("Pasta")})
	}
	if hashes := s.currentHashes(now); len(hashes) != 0 {
		t.Errorf("without menus: %v", hashes)
	}
	replace("Soup")
	soup := s.currentHashes(now)
	if len(soup) != 2 {
		t.Fatalf("hashes = %v, want two", soup)
	}
	if allocs := testing.AllocsPerRun(10, func() { s.currentHashes(now.Add(time.Hour)) }); allocs > 5 {
		t.Errorf("%v allocations with nothing changed: the hashes were worked out again", allocs)
	}
	replace("Salad")
	if salad := s.currentHashes(now); salad[today] == soup[today] {
		t.Error("today's hash stayed the same when its menu changed")
	}
	if next := s.currentHashes(now.AddDate(0, 0, 1)); len(next) != 1 || next[tomorrow] == "" {
		t.Errorf("the next day: %v, want %s only", next, tomorrow)
	}
	store.Prune(tomorrow)
	if hashes := s.currentHashes(now); hashes[today] != "" {
		t.Errorf("after pruning today: %v", hashes)
	}
}

// Every email address on the page is between Cloudflare's email_off comments. Otherwise
// Cloudflare adds a script for it to the end of the page that the page waits for, and offline
// an iPhone keeps that request waiting, so the page's own script never runs.
func TestEmailOff(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	page := w.Body.String()
	if !strings.Contains(page, "mensa@miszori.dev") {
		t.Fatal("the feedback address is missing")
	}
	// Outside the comments, no address is left.
	outside := regexp.MustCompile(`(?s)<!--email_off-->.*?<!--/email_off-->`).ReplaceAllString(page, "")
	if addresses := regexp.MustCompile(`[\w.+-]+@[\w-]+\.[\w.]+`).FindAllString(outside, -1); len(addresses) > 0 {
		t.Errorf("addresses outside <!--email_off-->: %v", addresses)
	}
}

// A link with a day that can't be read shows another day, and says so.
func TestUnreadableDay(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, zone) // a Saturday without menus
	soup := map[string]menu.Day{"2026-12-14": {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}}
	store.Replace("a", "2026-12-14", "2026-12-14", soup)
	s := &Server{Zone: zone, Store: store, Catalog: cat}

	for requested, want := range map[string]string{
		"foo":        "The day in this link couldn&#39;t be read. Showing Monday 14 December.",
		"2026-02-30": "The day in this link couldn&#39;t be read. Showing Monday 14 December.",
		"2026-14-12": "The day in this link couldn&#39;t be read. Showing Monday 14 December.",
		"":           "No menus for Saturday 12 December. Showing Monday 14 December.",
		"2026-12-14": "",
	} {
		p := s.buildPage("en", requested, "", now)
		if !strings.Contains(string(p.Notice), want) || (want == "" && p.Notice != "") {
			t.Errorf("?day=%s: notice %q, want %q", requested, p.Notice, want)
		}
		if p.Date != "2026-12-14" {
			t.Errorf("?day=%s: shows %s, want 2026-12-14", requested, p.Date)
		}
	}
	if p := s.buildPage("en", "foo", "", now); !strings.Contains(string(p.Notice), "Der Tag in diesem Link konnte nicht gelesen werden. Angezeigt wird Montag, 14. Dezember.") {
		t.Errorf("German text missing: %q", p.Notice)
	}
}

// A dish's counter shows after its name, unless the name already says it.
// A link to a day without menus (a weekend, the holidays, a day whose menus were taken back)
// shows the next day with menus, or the last if none comes after it, and says so.
func TestDayWithoutMenus(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	soup := menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}
	store.Replace(cat.Canteens[0].ID, "2026-12-14", "2026-12-21", map[string]menu.Day{"2026-12-14": soup, "2026-12-18": soup, "2026-12-21": soup})
	s := &Server{Zone: zone, Store: store, Catalog: cat}
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, zone) // a Monday with menus

	for _, c := range []struct{ requested, date, notice string }{
		{"2026-12-19", "2026-12-21", "No menus for Saturday 19 December. Showing Monday 21 December."},
		{"2026-12-15", "2026-12-18", "No menus for Tuesday 15 December. Showing Friday 18 December."},
		{"2027-03-01", "2026-12-21", "No menus for Monday 1 March. Showing Monday 21 December."},
		{"2026-12-18", "2026-12-18", ""},
		{"", "2026-12-14", ""},
	} {
		p := s.buildPage("en", c.requested, "", now)
		if p.Date != c.date {
			t.Errorf("?day=%s: shows %s, want %s", c.requested, p.Date, c.date)
		}
		if !strings.Contains(string(p.Notice), c.notice) || (c.notice == "" && p.Notice != "") {
			t.Errorf("?day=%s: notice %q, want %q", c.requested, p.Notice, c.notice)
		}
		if len(p.Canteens) == 0 {
			t.Errorf("?day=%s: no canteens shown", c.requested)
		}
	}
	// Today without menus, asked for by its date: the next day, as without a date.
	if p := s.buildPage("en", "2026-12-15", "", time.Date(2026, 12, 15, 10, 0, 0, 0, zone)); p.Date != "2026-12-18" ||
		!strings.Contains(string(p.Notice), "No menus for Tuesday 15 December. Showing Friday 18 December.") {
		t.Errorf("today without menus: shows %s with %q", p.Date, p.Notice)
	}
}

func TestLineLabel(t *testing.T) {
	for _, c := range []struct {
		name, line menu.Text
		want       string
	}{
		{menu.Same("Gemüse Eintopf"), menu.Same("garden"), `<span class="dish-line">garden</span>`},
		{menu.Same("Poly-Bowls"), menu.Same("POLY-BOWLS"), ``},
		{menu.Same("Tagessuppe: Kürbis"), menu.Same("Tagessuppe"), ``},
		{menu.Same("Hot & Cold Buffet"), menu.Same("Hot & Cold 100g"), `<span class="dish-line">Hot &amp; Cold 100g</span>`},
		{menu.Same("White Chili"), menu.Same("Hit"), `<span class="dish-line">Hit</span>`},
		{menu.Same("Curry"), menu.Text{}, ``},
		// Hidden in one language only.
		{menu.Text{EN: "Soup of the day", DE: "Kürbissuppe"}, menu.Text{EN: "SOUP OF THE DAY", DE: "TAGESSUPPE"},
			`<span class="dish-line" lang="de">TAGESSUPPE</span>`},
		{menu.Text{EN: "Pumpkin soup", DE: "Kürbissuppe"}, menu.Text{EN: "SOUP OF THE DAY", DE: "TAGESSUPPE"},
			`<span class="dish-line" lang="en">SOUP OF THE DAY</span><span class="dish-line" lang="de">TAGESSUPPE</span>`},
	} {
		if got := string(lineLabel(menu.Dish{Name: c.name, Line: c.line})); got != c.want {
			t.Errorf("%v at %v: %s, want %s", c.name, c.line, got, c.want)
		}
	}
}

// A dish's diet shows as an icon named in each language; an unknown diet shows none.
func TestDietIcon(t *testing.T) {
	// The same word in both languages: one icon, for both.
	got := string(dietIcon("vegan"))
	if strings.Count(got, "<svg") != 1 || !strings.Contains(got, `aria-label="vegan"`) || !strings.Contains(got, `href="#diet-vegan"`) || strings.Contains(got, "lang=") {
		t.Errorf("vegan: %s", got)
	}
	got = string(dietIcon("meat"))
	if !strings.Contains(got, `lang="en" role="img" aria-label="meat"`) || !strings.Contains(got, `lang="de" role="img" aria-label="Fleisch"`) {
		t.Errorf("meat: %s", got)
	}
	if got := dietIcon(""); got != "" {
		t.Errorf("unknown diet: %s", got)
	}
}

// The day picker shows whole weeks from Monday, with links only on days with menus.
func TestBuildCalendar(t *testing.T) {
	zone, err := time.LoadLocation("Europe/Zurich")
	if err != nil {
		t.Fatal(err)
	}
	c := buildCalendar([]string{"2026-12-08", "2026-12-09", "2026-12-14", "2026-12-21"}, "2026-12-09", zone)
	if len(c.Weeks) != 3 || len(c.Weekdays) != 7 {
		t.Fatalf("%d weeks, %d weekdays, want 3 and 7", len(c.Weeks), len(c.Weekdays))
	}
	if got := c.Weeks[0][0]; got.Date != "2026-12-07" || got.Day != 7 || got.Link {
		t.Errorf("first cell %+v, want Monday 7 December without a link", got)
	}
	if got := c.Weeks[0][1]; !got.Link || got.Selected {
		t.Errorf("8 December %+v, want a link, not selected", got)
	}
	if got := c.Weeks[0][2]; !got.Link || !got.Selected {
		t.Errorf("9 December %+v, want the selected link", got)
	}
	if got := c.Weeks[2][6].Date; got != "2026-12-27" {
		t.Errorf("last cell %s, want Sunday 27 December", got)
	}
	if !strings.Contains(string(c.Month), "December") || !strings.Contains(string(c.Month), "Dezember") {
		t.Errorf("month %s", c.Month)
	}
	if !strings.Contains(string(c.Weekdays[1].Initial), `lang="de">D<`) {
		t.Errorf("Tuesday's German initial: %s", c.Weekdays[1].Initial)
	}

	// Across a month's end; the clocks don't matter.
	c = buildCalendar([]string{"2026-12-30", "2027-01-04"}, "", zone)
	if len(c.Weeks) != 2 || c.Weeks[0][0].Date != "2026-12-28" || c.Weeks[1][6].Date != "2027-01-10" {
		t.Errorf("weeks across the new year: %d, from %s", len(c.Weeks), c.Weeks[0][0].Date)
	}
	if !strings.Contains(string(c.Month), "December – January") {
		t.Errorf("month across the new year: %s", c.Month)
	}
	if got := buildCalendar(nil, "", zone); len(got.Weeks) != 0 {
		t.Errorf("no menus: %d weeks", len(got.Weeks))
	}
}

// The page links every launch image, for its screen and colours, and each is served.
func TestLaunchImages(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		return w
	}

	links := regexp.MustCompile(`<link rel="apple-touch-startup-image" href="([^"]+)" media="([^"]+)">`).
		FindAllStringSubmatch(get("/").Body.String(), -1)
	if len(links) == 0 {
		t.Fatal("the page links no launch images")
	}
	themes := map[string]int{}
	for _, link := range links {
		href, media := link[1], link[2]
		m := regexp.MustCompile(`/static/launch/(\d+)x(\d+)x(\d)-(light|dark)\.png\?v=`).FindStringSubmatch(href)
		if m == nil {
			t.Errorf("unexpected launch image %q", href)
			continue
		}
		want := fmt.Sprintf("(device-width: %spx) and (device-height: %spx) and (-webkit-device-pixel-ratio: %s) and (prefers-color-scheme: %s)", m[1], m[2], m[3], m[4])
		if media != want {
			t.Errorf("%s: media = %q, want %q", href, media, want)
		}
		themes[m[4]]++
		if w := get(href); w.Code != http.StatusOK || w.Header().Get("Content-Type") != "image/png" {
			t.Errorf("%s: status %d, Content-Type %q", href, w.Code, w.Header().Get("Content-Type"))
		}
	}
	if themes["light"] != themes["dark"] {
		t.Errorf("%d light and %d dark launch images", themes["light"], themes["dark"])
	}
}

// A text a mode changes is on the page in every mode, the others only once.
func TestModeTexts(t *testing.T) {
	modeTexts["informatiker"]["en"]["lunch"] = "lunch()"
	defer delete(modeTexts["informatiker"]["en"], "lunch")
	want := `<span data-mode-text=""><span lang="en">Lunch</span><span lang="de">Mittag</span></span>` +
		`<span data-mode-text="informatiker"><span lang="en">lunch()</span><span lang="de">Mittag</span></span>`
	if got := string(tr("lunch")); got != want {
		t.Errorf("tr(lunch) = %s\nwant %s", got, want)
	}
	if got := string(tr("dinner")); strings.Contains(got, "data-mode-text") {
		t.Errorf("tr(dinner) = %s, want it once", got)
	}
}

func TestISODates(t *testing.T) {
	day := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	want := `<span data-mode-text=""><span lang="en">Thu 17</span><span lang="de">Do 17</span></span>` +
		`<span data-mode-text="informatiker">2026-12-17</span>`
	if got := string(dated(both(shortDay("en", day), shortDay("de", day)), both(day.Format(time.DateOnly), ""))); got != want {
		t.Errorf("dated = %s\nwant %s", got, want)
	}
	if got := isoMonthSpan(day, day.AddDate(0, 1, 0)); got != "2026-12 – 2027-01" {
		t.Errorf("isoMonthSpan = %q", got)
	}
}

// Browsers get the JavaScript and CSS without comments, as the same types as before, and all
// other files as they are.
// An address that doesn't exist: a page with a way to the menus in a browser, else plain text.
// The page sw.js shows when no day is saved: the same for everyone, and nothing of it in the way of
// the offline copy (a redirect, or a file of another site).
func TestOfflinePage(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	h := (&Server{Zone: zone, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/offline", nil))
	if w.Code != http.StatusOK || w.Header().Get("Content-Security-Policy") == "" || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("status %d, headers %v", w.Code, w.Header())
	}
	for _, want := range []string{"You&#39;re offline.", "Du bist offline.", `<a class="chip primary" href="">`, "/static/app.css?v="} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("the page lacks %q", want)
		}
	}
}

func TestNotFound(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	h := (&Server{Zone: zone, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	get := func(path, accept string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Accept", accept)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	browser := get("/menu/<script>alert(1)</script>", "text/html,application/xhtml+xml,*/*;q=0.8")
	body := browser.Body.String()
	if browser.Code != http.StatusNotFound || browser.Header().Get("Content-Security-Policy") == "" || browser.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("in a browser: status %d, headers %v", browser.Code, browser.Header())
	}
	for _, want := range []string{"This page doesn&#39;t exist.", "Diese Seite gibt es nicht.", `<a class="chip primary" href="/">`} {
		if !strings.Contains(body, want) {
			t.Errorf("the page lacks %q", want)
		}
	}
	if strings.Contains(body, "alert(1)") {
		t.Error("the page repeats the address")
	}
	if w := get("/wp-login.php", "*/*"); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "<") {
		t.Errorf("for a script: status %d, %q", w.Code, w.Body)
	}
}

func TestStaticFiles(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	h := (&Server{Zone: zone, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	for path, c := range map[string]struct {
		file, kind string
		changed    bool
	}{
		"/static/app.js":       {"app", "text/javascript; charset=utf-8", true},
		"/static/boot.js":      {"static/boot.js", "text/javascript; charset=utf-8", true},
		"/sw.js":               {"static/sw.js", "text/javascript; charset=utf-8", true},
		"/static/app.css":      {"static/app.css", "text/css; charset=utf-8", true},
		"/static/icon-512.png": {"static/icon-512.png", "image/png", false},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != http.StatusOK || w.Header().Get("Content-Type") != c.kind {
			t.Errorf("%s: status %d, %s; want 200, %s", path, w.Code, w.Header().Get("Content-Type"), c.kind)
		}
		var raw []byte
		if c.file == "app" { // joined from its parts
			raw = script.Join(files, "app", appParts)
		} else if raw, _ = files.ReadFile(c.file); raw == nil {
			t.Fatalf("no %s", c.file)
		}
		if c.changed != (w.Body.Len() < len(raw)) || !c.changed && w.Body.String() != string(raw) {
			t.Errorf("%s: %d bytes of %d", path, w.Body.Len(), len(raw))
		}
	}

	// No list of the files.
	for _, path := range []string{"/static/", "/static/launch/", "/static/launch"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code == http.StatusOK {
			t.Errorf("%s: status %d, want no list of files", path, w.Code)
		}
	}
	// A file that can't exist isn't found, like any other that doesn't.
	for _, path := range []string{"/static/%ff", "/static/launch/%ff.png", "/static/none.js"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", path, w.Code)
		}
	}
	// The indentation goes, so no string (`...`) may go over several lines.
	scripts := script.Join(files, "app", appParts)
	for _, name := range []string{"static/boot.js", "static/sw.js", "static/pow.js"} {
		data, _ := files.ReadFile(name)
		scripts = append(scripts, data...)
	}
	for line := range strings.Lines(string(withoutComments("a.js", scripts))) {
		if strings.Count(line, "`")%2 != 0 {
			t.Errorf("a string over several lines: %s", line)
		}
	}

	for _, c := range []struct{ name, in, want string }{
		{"a.js", "// Top.\nlet a = 1; // stays\n  // Gone.\n\n  b('//x'); /* stays */\n", "let a = 1; // stays\n\nb('//x'); /* stays */\n"},
		{"a.css", "/* Top,\n   two lines. */\na { b: c; /* d */ }\n/* e */ f { g: h; }\n", "a { b: c;  }\n f { g: h; }\n"},
	} {
		if got := string(withoutComments(c.name, []byte(c.in))); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

func TestDishPreview(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	today := time.Now().In(zone).Format(time.DateOnly)
	day, _ := time.ParseInLocation(time.DateOnly, today, zone)
	canteen, other := cat.Canteens[0], cat.Canteens[1]
	pasta := menu.Dish{Name: menu.Text{EN: "Pasta & pesto", DE: "Pasta mit Pesto"}, Prices: menu.Prices{Student: 7.5}, Photo: "https://example.com/pasta.jpg"}
	salad := menu.Dish{Name: menu.Same("Salad"), Prices: menu.Prices{Student: 2.6}, Per100g: true}
	store.Replace(canteen.ID, today, today, map[string]menu.Day{today: {Lunch: menu.Meal{Dishes: []menu.Dish{pasta, salad}}}})
	// The same salad elsewhere: a link names the canteen's.
	store.Replace(other.ID, today, today, map[string]menu.Day{today: {Lunch: menu.Meal{Dishes: []menu.Dish{salad}}}})
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(), Domain: "mensa.example"}).Handler()
	get := func(target string) string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d", target, w.Code)
		}
		return w.Body.String()
	}
	meta := func(page, property string) string {
		m := regexp.MustCompile(`<meta property="` + property + `" content="([^"]*)">`).FindStringSubmatch(page)
		if m == nil {
			return ""
		}
		return html.UnescapeString(m[1])
	}

	pastaID := dishID(canteen.ID, "Pasta mit Pesto", "Pasta & pesto")
	page := get("/?day=" + today + "&meal=lunch&dish=" + pastaID)
	for property, want := range map[string]string{
		"og:title":       "Pasta & pesto",
		"og:description": canteen.Name + " · " + longDay("en", day) + " · Lunch · CHF 7.50",
		"og:url":         "https://mensa.example/?day=" + today + "&dish=" + pastaID + "&meal=lunch",
		"og:image":       "https://mensa.example/photos/" + menu.PhotoKey(pasta.Photo) + photos.LargeSuffix + ".jpg",
		"og:image:width": strconv.Itoa(photos.LargeWidth),
		"og:image:alt":   "Pasta & pesto",
		"og:locale":      "en_US",
	} {
		if got := meta(page, property); got != want {
			t.Errorf("%s = %q, want %q", property, got, want)
		}
	}
	if strings.Contains(page, `og:image:height`) {
		t.Error("a height for a photo of unknown height")
	}
	// In German, as the sharer reads it; the page itself is the same.
	de := get("/?day=" + today + "&meal=lunch&dish=" + pastaID + "&lang=de")
	if got := meta(de, "og:title"); got != "Pasta mit Pesto" {
		t.Errorf("German title %q", got)
	}
	if got, want := meta(de, "og:description"), canteen.Name+" · "+longDay("de", day)+" · Mittag · CHF 7.50"; got != want {
		t.Errorf("German description %q, want %q", got, want)
	}
	if meta(de, "og:locale") != "de_CH" || !strings.Contains(de, `<html lang="en">`) {
		t.Error("German preview: locale, or the page's language changed")
	}
	// Without a photo: the site's image; sold by weight: per 100 g.
	salads := get("/?day=" + today + "&meal=lunch&dish=" + dishID(other.ID, "Salad", "Salad"))
	if got := meta(salads, "og:description"); !strings.HasPrefix(got, other.Name+" ·") || !strings.HasSuffix(got, "CHF 2.60 per 100 g") {
		t.Errorf("salad description %q", got)
	}
	if !strings.Contains(meta(salads, "og:image"), "/static/og.png") || meta(salads, "og:image:height") != "630" {
		t.Errorf("salad image %q", meta(salads, "og:image"))
	}
	// A dish that isn't on the menu, and no dish: the site's preview.
	for _, target := range []string{"/?day=" + today + "&dish=12345678", "/?dish=%3Cscript%3E", "/"} {
		page := get(target)
		if meta(page, "og:title") != "Mensaplan Zürich" || meta(page, "og:url") != "https://mensa.example/" {
			t.Errorf("%s: title %q, url %q", target, meta(page, "og:title"), meta(page, "og:url"))
		}
	}
}

func TestDishID(t *testing.T) {
	// The same as share.js works out (checked in the browser tests): FNV-1a of the UTF-8 bytes.
	if got := dishID("polyterrasse", "Älplermagronen", "Alpine macaroni"); got != "a4d480be" {
		t.Errorf("dishID %q, want a4d480be", got)
	}
	if dishID("a", "x", "y") == dishID("b", "x", "y") {
		t.Error("the same id in two canteens")
	}
}

// The canteens without a meal they usually have on that weekday are listed: going by the same
// weekday of the weeks around it, not by other days.
func TestIdleCanteens(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	day := "2026-12-14" // a Monday
	soup := menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}
	later := "2026-12-21" // the next one
	both, lunch, dinner, closed, never := cat.Canteens[0], cat.Canteens[1], cat.Canteens[2], cat.Canteens[3], cat.Canteens[4]
	// Both meals on both Mondays; lunch on the first, dinner on the next; the other way round;
	// nothing on the first, both on the next; nothing on either.
	store.Replace(both.ID, day, later, map[string]menu.Day{day: {Lunch: soup, Dinner: soup}, later: {Lunch: soup, Dinner: soup}})
	store.Replace(lunch.ID, day, later, map[string]menu.Day{day: {Lunch: soup}, later: {Dinner: soup}})
	store.Replace(dinner.ID, day, later, map[string]menu.Day{day: {Dinner: soup}, later: {Lunch: soup}})
	store.Replace(closed.ID, later, later, map[string]menu.Day{later: {Lunch: soup, Dinner: soup}})
	// One that serves lunch only, ever: never listed without dinner.
	only := cat.Canteens[5]
	store.Replace(only.ID, later, later, map[string]menu.Day{later: {Lunch: soup}})
	// One that serves on Tuesdays, never on a Monday: no news on a Monday.
	tuesdays := cat.Canteens[6]
	store.Replace(tuesdays.ID, "2026-12-15", "2026-12-15", map[string]menu.Day{"2026-12-15": {Lunch: soup, Dinner: soup}})
	// Those only the archive knows: dinner two Mondays ago; lunch on a Monday too long ago, and
	// on a Tuesday.
	recent, longAgo := cat.Canteens[7], cat.Canteens[8]
	past := &archive.Archive{Dir: filepath.Join(t.TempDir(), "archive")}
	if err := past.Load(); err != nil {
		t.Fatal(err)
	}
	if err := past.Save(map[string]map[string]menu.Day{
		"2026-11-09": {longAgo.ID: {Lunch: soup}}, // five weeks before
		"2026-11-30": {recent.ID: {Dinner: soup}},
		"2026-12-08": {longAgo.ID: {Lunch: soup}},
	}); err != nil {
		t.Fatal(err)
	}
	p := (&Server{Zone: zone, Store: store, Catalog: cat, History: past}).buildPage("en", day, "", time.Date(2026, 12, 14, 10, 0, 0, 0, zone))

	missing := map[string]string{}
	for _, c := range p.Idle {
		missing[c.ID] = c.Missing
		// Its week (see week.js) shows where it is.
		if c.Address == "" || c.MapURL == "" {
			t.Errorf("%s has no address or map: %+v", c.ID, c)
		}
	}
	want := map[string]string{lunch.ID: "dinner", dinner.ID: "lunch", closed.ID: "lunch dinner", only.ID: "lunch", recent.ID: "dinner"}
	if !maps.Equal(missing, want) {
		t.Errorf("listed %v, want %v (not %s, which serves both, nor %s, which serves nothing)", missing, want, both.ID, never.ID)
	}
	if !slices.IsSortedFunc(p.Idle, func(a, b idleView) int { return a.Order - b.Order }) {
		t.Error("idle canteens not in catalog order")
	}
	if len(p.Canteens) != 3 {
		t.Errorf("%d canteens with menus, want 3", len(p.Canteens))
	}
}

// Each canteen says when it first opens on a later day offered, for the label of one closed
// for the day (see status.js): the first meal served there, by its opening time.
func TestNextOpening(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	day, tomorrow, monday := "2026-12-18", "2026-12-19", "2026-12-21"
	soup := func(from string) menu.Meal {
		return menu.Meal{From: from, To: "14:00", Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}
	}
	daily, weekdays, dinner, last := cat.Canteens[0], cat.Canteens[1], cat.Canteens[2], cat.Canteens[3]
	store.Replace(daily.ID, day, monday, map[string]menu.Day{day: {Lunch: soup("11:00")}, tomorrow: {Lunch: soup("11:15")}, monday: {Lunch: soup("11:30")}})
	store.Replace(weekdays.ID, day, monday, map[string]menu.Day{day: {Lunch: soup("11:00")}, monday: {Lunch: soup("11:30")}})
	store.Replace(dinner.ID, day, monday, map[string]menu.Day{day: {Dinner: soup("17:00")}, tomorrow: {Dinner: soup("17:30")}})
	store.Replace(last.ID, day, day, map[string]menu.Day{day: {Lunch: soup("11:00")}})
	p := (&Server{Zone: zone, Store: store, Catalog: cat}).buildPage("en", day, "", time.Date(2026, 12, 18, 15, 0, 0, 0, zone))

	next := map[string]string{}
	for _, c := range p.Canteens {
		next[c.ID] = c.Next
	}
	want := map[string]string{daily.ID: tomorrow + " 11:15", weekdays.ID: monday + " 11:30", dinner.ID: tomorrow + " 17:30", last.ID: ""}
	if !maps.Equal(next, want) {
		t.Errorf("next openings %v, want %v", next, want)
	}
}

// Today's page opens on dinner once every lunch is over, if there is a dinner; a meal asked
// for, and other days, keep theirs.
func TestFirstMeal(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	day, later := "2026-12-18", "2026-12-21"
	meal := func(from, to string) menu.Meal {
		return menu.Meal{From: from, To: to, Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}
	}
	store.Replace(cat.Canteens[0].ID, day, later, map[string]menu.Day{day: {Lunch: meal("11:00", "13:30"), Dinner: meal("17:00", "19:30")}, later: {Lunch: meal("11:00", "13:30")}})
	store.Replace(cat.Canteens[1].ID, day, later, map[string]menu.Day{day: {Lunch: meal("11:15", "14:00")}, later: {Lunch: meal("11:00", "13:30")}})
	s := &Server{Zone: zone, Store: store, Catalog: cat}
	for _, c := range []struct {
		date, asked, clock, want string
	}{
		{day, "", "13:45", "lunch"},  // one lunch still on
		{day, "", "14:00", "dinner"}, // the last lunch is over
		{day, "lunch", "18:00", "lunch"},
		{later, "", "18:00", "lunch"}, // not today
	} {
		var h, m int
		fmt.Sscanf(c.clock, "%d:%d", &h, &m)
		now := time.Date(2026, 12, 18, h, m, 0, 0, zone)
		if got := s.buildPage("en", c.date, c.asked, now).Meal; got != c.want {
			t.Errorf("%s at %s (asked %q): %s, want %s", c.date, c.clock, c.asked, got, c.want)
		}
	}
	// Without a dinner today, lunch stays.
	store.Replace(cat.Canteens[0].ID, day, later, map[string]menu.Day{day: {Lunch: meal("11:00", "13:30")}})
	if got := s.buildPage("en", day, "", time.Date(2026, 12, 18, 18, 0, 0, 0, zone)).Meal; got != "lunch" {
		t.Errorf("without a dinner: %s, want lunch", got)
	}
}

// The days of this week that have passed are served to the week view (past=1), and only them.
func TestPastDaysOfTheWeek(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().In(zone)
	monday := menu.WeekStart(now)
	date := func(t time.Time) string { return t.Format(time.DateOnly) }
	days := map[string]menu.Day{}
	for d := monday.AddDate(0, 0, -3); d.Before(now.AddDate(0, 0, 2)); d = d.AddDate(0, 0, 1) {
		days[date(d)] = menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup " + date(d))}}}}
	}
	store.Replace(cat.Canteens[0].ID, date(monday.AddDate(0, 0, -3)), date(now.AddDate(0, 0, 1)), days)
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		return w
	}
	for _, day := range []string{date(monday.AddDate(0, 0, -3)), date(now), date(now.AddDate(0, 0, 1)), "garbage", ""} {
		if w := get("/?past=1&day=" + day); w.Code != http.StatusNotFound {
			t.Errorf("past=1&day=%s: %d, want 404", day, w.Code)
		}
	}
	if date(monday) == date(now) {
		t.Log("today is a Monday: no day of this week has passed")
		return
	}
	w := get("/?past=1&day=" + date(monday))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `<body data-date="`+date(monday)+`"`) || !strings.Contains(w.Body.String(), "Soup "+date(monday)) {
		t.Errorf("past=1&day=%s: %d, without that day's menus", date(monday), w.Code)
	}
	if w := get("/?day=" + date(monday)); w.Code != http.StatusFound {
		t.Errorf("day=%s without past=1: %d, want a redirect", date(monday), w.Code)
	}
}

// Every day with menus from today on is offered, as far as the refresher fetches (three weeks).
func TestOfferedDays(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	monday := time.Date(2026, 12, 14, 0, 0, 0, 0, zone)
	days := map[string]menu.Day{}
	var want []string
	for d := range 21 {
		date := monday.AddDate(0, 0, d).Format(time.DateOnly)
		if wd := monday.AddDate(0, 0, d).Weekday(); wd == time.Saturday || wd == time.Sunday {
			continue
		}
		days[date] = menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}
		if d >= 2 {
			want = append(want, date)
		}
	}
	store.Replace(cat.Canteens[0].ID, "2026-12-14", "2027-01-03", days)
	s := &Server{Zone: zone, Store: store, Catalog: cat}
	if got := s.offered("2026-12-16"); !slices.Equal(got, want) {
		t.Errorf("offered: %v, want %v", got, want)
	}
}

// "Tomorrow", a shortcut of the app, goes to the next day with menus, keeping the meal; without
// one, to the day after today.
func TestTomorrow(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	now := time.Now().In(zone)
	date := func(days int) string { return now.AddDate(0, 0, days).Format(time.DateOnly) }
	location := func() string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/?day=tomorrow&meal=dinner", nil))
		if w.Code != http.StatusFound {
			t.Fatalf("status %d, want 302", w.Code)
		}
		return w.Header().Get("Location")
	}
	if got, want := location(), "/?day="+date(1)+"&meal=dinner"; got != want {
		t.Errorf("no menus: %s, want %s", got, want)
	}
	soup := menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}
	store.Replace(cat.Canteens[0].ID, date(0), date(3), map[string]menu.Day{date(0): soup, date(3): soup})
	if got, want := location(), "/?day="+date(3)+"&meal=dinner"; got != want {
		t.Errorf("menus in three days: %s, want %s", got, want)
	}
}

// A refresh may change the days while "tomorrow" is worked out.
func TestTomorrowDuringRefresh(t *testing.T) {
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{Zone: time.UTC, Store: store, Photos: http.NotFoundHandler(), Log: slog.Default()}).Handler()
	now := time.Now().UTC()
	days := map[string]menu.Day{}
	for d := -6; d <= 1; d++ {
		days[now.AddDate(0, 0, d).Format(time.DateOnly)] = menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}
	}
	tomorrow := now.AddDate(0, 0, 1).Format(time.DateOnly)
	stop, stopped := make(chan struct{}), make(chan struct{})
	defer func() { close(stop); <-stopped }()
	go func() {
		defer close(stopped)
		for {
			select {
			case <-stop:
				return
			default:
				store.Replace("a", "2000-01-01", "2999-01-01", days)
				store.Prune(tomorrow)
			}
		}
	}()
	for range 20_000 {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/?day=tomorrow", nil))
		if got := w.Header().Get("Location"); got != "/?day="+tomorrow {
			t.Fatalf("%q, want %s", got, tomorrow)
		}
	}
}

// Days that aren't dates, from a damaged menus.json, are neither shown nor in the day picker, which
// would count its weeks from the year 1.
func TestDamagedDays(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	if c := buildCalendar([]string{"2026-12-1~", "2026-12-16", "2026-12-9x"}, "2026-12-16", zone); len(c.Weeks) != 1 || !c.Weeks[0][2].Selected {
		t.Errorf("%d weeks, want the one of the date", len(c.Weeks))
	}
	if c := buildCalendar([]string{"2026-12-1~"}, "2026-12-16", zone); len(c.Weeks) != 0 {
		t.Errorf("%d weeks without any date", len(c.Weeks))
	}
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	soup := menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}
	store.Replace("a", "2026-12-01", "2026-12-31", map[string]menu.Day{"2026-12-16": soup, "2026-12-1~": soup, "2026-12-3": soup})
	if got := (&Server{Zone: zone, Store: store}).offered("2026-12-16"); !slices.Equal(got, []string{"2026-12-16"}) {
		t.Errorf("offered: %q, want the date only", got)
	}
}

// A dish is new the first day its canteen serves it, as far as the archive and the store's
// earlier days know, once the canteen's menus are known for NewAfter days.
func TestNewDishes(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	lunch := func(names ...string) menu.Day {
		var dishes []menu.Dish
		for _, n := range names {
			dishes = append(dishes, menu.Dish{Name: menu.Text{EN: "en " + n, DE: n}})
		}
		return menu.Day{Lunch: menu.Meal{From: "11:00", To: "14:00", Dishes: dishes}}
	}
	known, young, unknown := cat.Canteens[0].ID, cat.Canteens[1].ID, cat.Canteens[2].ID
	past := &archive.Archive{Dir: filepath.Join(t.TempDir(), "archive")}
	if err := past.Load(); err != nil {
		t.Fatal(err)
	}
	// Saved after Load, as the refresh does: it counts too.
	if err := past.Save(map[string]map[string]menu.Day{
		"2026-10-01": {known: lunch("Curry")},
		"2026-11-20": {young: lunch("Curry")},
	}); err != nil {
		t.Fatal(err)
	}
	monday, day, next := "2026-12-14", "2026-12-18", "2026-12-21"
	store.Replace(known, monday, next, map[string]menu.Day{
		monday: lunch("Pasta"),
		day:    lunch("curry", "Pasta", "Risotto  al  limone"),
		next:   lunch("Risotto al Limone", "Tofu"),
	})
	store.Replace(young, day, day, map[string]menu.Day{day: lunch("Ramen")})
	store.Replace(unknown, day, day, map[string]menu.Day{day: lunch("Ramen")})

	newOn := func(s *Server, date string) []string {
		var out []string
		for _, c := range s.buildPage("en", date, "lunch", time.Date(2026, 12, 18, 10, 0, 0, 0, zone)).Canteens {
			for _, d := range c.Meals[0].Dishes {
				if d.New {
					out = append(out, c.ID+" "+d.NameDE)
				}
			}
		}
		return out
	}
	s := &Server{Zone: zone, Store: store, Catalog: cat, History: past}
	if got, want := newOn(s, day), []string{known + " Risotto  al  limone"}; !slices.Equal(got, want) {
		t.Errorf("new on %s: %q, want %q", day, got, want)
	}
	if got, want := newOn(s, next), []string{known + " Tofu"}; !slices.Equal(got, want) {
		t.Errorf("new on %s: %q, want %q", next, got, want)
	}
	// Loaded again from disk, at the next start.
	again := &archive.Archive{Dir: past.Dir}
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	if got := again.FirstServed(known, "curry"); got != "2026-10-01" {
		t.Errorf("after loading again: curry first served %q", got)
	}
	if got := newOn(&Server{Zone: zone, Store: store, Catalog: cat}, day); got != nil {
		t.Errorf("without an archive: %q new", got)
	}
}

// A page is made once a minute at most while the menus stay the same, and at once when they change.
func TestRenderedPages(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	today := time.Now().In(zone).Format(time.DateOnly)
	serve := func(dish string) {
		store.Replace(cat.Canteens[0].ID, today, today, map[string]menu.Day{
			today: {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same(dish)}}}},
		})
	}
	serve("Soup")
	s := &Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(), Domain: "mensa.example"}
	h := s.Handler()
	get := func(target string) string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d", target, w.Code)
		}
		return w.Body.String()
	}
	// Whatever else the address has, it is the same page; other pages are not mixed up with it.
	for _, target := range []string{"/", "/?x=1", "/?x=2", "/?day=" + today, "/?meal=dinner", "/?day=" + today + "&meal=dinner"} {
		if page := get(target); !strings.Contains(page, "Soup") || strings.Contains(target, "dinner") != strings.Contains(page, `data-meal-label="lunch" hidden`) {
			t.Errorf("%s: another page", target)
		}
	}
	if n := len(s.pages.pages); n != 4 {
		t.Errorf("%d pages kept, want 4", n)
	}
	// Those of any address someone makes up aren't kept, but one for all days that can't be read.
	for _, target := range []string{"/?day=2999-01-01", "/?day=foo", "/?day=2027-02-31", "/?meal=foo", "/?dish=01234567"} {
		get(target)
	}
	if n := len(s.pages.pages); n != 5 {
		t.Errorf("%d pages kept after made-up addresses, want 5", n)
	}
	serve("Curry")
	if page := get("/"); !strings.Contains(page, "Curry") || strings.Contains(page, "Soup") {
		t.Error("the menus changed, but not the page")
	}

	// A minute later, or on another day, the page is made again.
	made := 0
	at := func(now time.Time) {
		_, _ = s.pages.get("test", now, store.Changes, func() (*renderedPage, error) { made++; return &renderedPage{}, nil })
	}
	noon := time.Date(2026, 12, 14, 12, 0, 0, 0, zone)
	midnight := time.Date(2026, 12, 15, 0, 0, 0, 0, zone)
	for i, step := range []struct {
		now  time.Time
		want int
	}{{noon, 1}, {noon.Add(59 * time.Second), 1}, {noon.Add(time.Minute), 2}, {midnight.Add(-time.Second), 3}, {midnight, 4}} {
		if at(step.now); made != step.want {
			t.Errorf("step %d: made %d times, want %d", i, made, step.want)
		}
	}
}

// Only the current version of a static file may be kept for long: another one, of a page from
// before or after a deploy, would be kept with this version's content. Every link the server
// writes has the current one.
func TestStaticCaching(t *testing.T) {
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Zone: time.UTC, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default()}
	s.Admin = &admin.Page{Store: store, Catalog: cat, Zone: time.UTC, Log: slog.Default(), StaticVersion: s.StaticVersion(),
		Monitor: openMonitor(t), Photos: &photos.Handler{Dir: t.TempDir(), Lookup: store.PhotoURL}}
	h := s.Handler()
	get := func(target string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Header.Set("Accept", "text/html")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	cached := func(target string) string {
		t.Helper()
		w := get(target)
		if w.Code != http.StatusOK {
			t.Errorf("%s: status %d", target, w.Code)
		}
		return w.Header().Get("Cache-Control")
	}
	const year, day = "public, max-age=31536000, immutable", "public, max-age=86400"
	link := regexp.MustCompile(`/static/[^"?\s]+\?v=[^"\s]*`)
	links := map[string]bool{"/static/pow.js?v=" + s.version: true} // stats.js writes it with the page's version
	for page, atLeast := range map[string]int{"/": 20, "/offline": 2, "/no-such-page": 2, "/admin": 1} {
		found := link.FindAllString(get(page).Body.String(), -1)
		if len(found) < atLeast {
			t.Errorf("%s: only %d links with a version", page, len(found))
		}
		for _, l := range found {
			links[l] = true
		}
	}
	for l := range links {
		if got := cached(l); got != year {
			t.Errorf("%s: Cache-Control %q, want %q", l, got, year)
		}
	}
	for target, want := range map[string]string{
		"/static/app.js": day, "/favicon.ico": day, "/static/app.js?v=": "no-store", "/static/app.js?v=0": "no-store", "/static/app.js?v=" + s.version + "0": "no-store",
	} {
		if got := cached(target); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", target, got, want)
		}
	}
}

func openMonitor(t *testing.T) *monitor.Monitor {
	t.Helper()
	m, err := monitor.Open(filepath.Join(t.TempDir(), "monitor.json"), time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// A browser that has the current static files, or service worker, isn't sent them again.
func TestNotModified(t *testing.T) {
	s := &Server{Photos: http.NotFoundHandler(), Log: slog.Default()}
	h := s.Handler()
	for _, target := range []string{"/sw.js", "/static/app.js", "/static/fonts/instrument-sans-latin-wght-normal.woff2", "/favicon.ico"} {
		get := func(tag string) *httptest.ResponseRecorder {
			r := httptest.NewRequest("GET", target, nil)
			r.Header.Set("If-None-Match", tag)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			return w
		}
		first := get("")
		if first.Code != http.StatusOK || first.Header().Get("ETag") == "" {
			t.Errorf("%s: status %d, ETag %q", target, first.Code, first.Header().Get("ETag"))
		}
		if again := get(first.Header().Get("ETag")); again.Code != http.StatusNotModified || again.Body.Len() > 0 {
			t.Errorf("%s again: status %d, %d bytes", target, again.Code, again.Body.Len())
		}
		if other := get(`"0"`); other.Code != http.StatusOK {
			t.Errorf("%s with an outdated copy: status %d", target, other.Code)
		}
	}
}
