package admin

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
)

// The saved menus are those the site shows and those in the archive, by day or searched.
func TestSaved(t *testing.T) {
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	dish := func(en, de, with string) menu.Dish {
		return menu.Dish{Name: menu.Text{EN: en, DE: de}, Description: menu.Same(with)}
	}
	lunch := func(dishes ...menu.Dish) menu.Day { return menu.Day{Lunch: menu.Meal{Dishes: dishes}} }
	curry, soup := dish("Green Curry", "Grünes Curry", "Rice / Peas"), dish("Pea soup", "Erbsensuppe", "Bread")
	store.Replace("b", "2026-12-24", "2026-12-25", map[string]menu.Day{"2026-12-24": lunch(curry), "2026-12-25": {Dinner: menu.Meal{Dishes: []menu.Dish{curry, soup}}}})
	past := &archive.Archive{Dir: filepath.Join(dir, "archive")}
	if err := past.Save(map[string]map[string]menu.Day{
		"2026-12-01": {"a": lunch(dish("", "GRÜNES  Curry", "")), "b": lunch(soup), "gone": lunch(soup), "closed": {}},
	}); err != nil {
		t.Fatal(err)
	}
	p := &Page{Store: store, Archive: past, Zone: time.UTC, Log: slog.New(slog.DiscardHandler),
		Catalog: &catalog.Catalog{Canteens: []catalog.Canteen{{ID: "b", Name: "Bee"}, {ID: "a", Name: "Ay"}, {ID: "closed", Name: "Closed"}}}}
	get := func(query string, into any) int {
		t.Helper()
		w := httptest.NewRecorder()
		p.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/admin/saved.json"+query, nil))
		if w.Code == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), into); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code
	}

	// By day. The canteens are in the catalog's order, one that has gone from it last.
	for _, c := range []struct {
		day, canteens string
		archived      bool
	}{
		{"2026-12-24", "Bee", false},
		{"2026-12-01", "Bee Ay gone", true},
		{"2026-12-02", "", false},
	} {
		var got savedDay
		if code := get("?day="+c.day, &got); code != http.StatusOK {
			t.Fatalf("%s: status %d", c.day, code)
		}
		var names []string
		for _, canteen := range got.Canteens {
			names = append(names, canteen.Name)
		}
		if strings.Join(names, " ") != c.canteens || got.Archived != c.archived || got.Day != c.day || !slices.Equal(got.Days, []string{"2026-12-01", "2026-12-24", "2026-12-25"}) {
			t.Errorf("%s: %+v", c.day, got)
		}
	}
	// Only a day can be asked for, not a file.
	for _, day := range []string{"../menus", "2026-13-01", "2026-12-01.json.gz", "x"} {
		if code := get("?day="+day, nil); code != http.StatusBadRequest {
			t.Errorf("day %q: status %d", day, code)
		}
	}

	// Searched: every word, in the names and descriptions of both languages; the same dish under
	// different spellings is one.
	for query, want := range map[string]string{
		"?find=":                    "Green Curry 3 2026-12-01, Pea soup 3 2026-12-01",
		"?find=gr%C3%BCnes":         "Green Curry 3 2026-12-01",
		"?find=PEA+rice":            "Green Curry 2 2026-12-24",
		"?find=soup&canteen=b":      "Pea soup 2 2026-12-01",
		"?find=curry&canteen=a":     "GRÜNES  Curry 1 2026-12-01",
		"?find=pizza":               "",
		"?find=soup&canteen=nobody": "",
	} {
		var got foundDishes
		get(query, &got)
		var lines []string
		for _, d := range got.Dishes {
			lines = append(lines, fmt.Sprintf("%s %d %s", d.Name.In("en"), d.Times, d.First))
		}
		if strings.Join(lines, ", ") != want || got.Total != len(lines) || got.Unreadable != 0 {
			t.Errorf("%s: %q (%d in all), want %q", query, lines, got.Total, want)
		}
	}
	var found foundDishes
	get("?find=soup", &found)
	if want := []serving{{"2026-12-25", "Bee", "dinner"}, {"2026-12-01", "gone", "lunch"}, {"2026-12-01", "Bee", "lunch"}}; !slices.Equal(found.Dishes[0].Served, want) {
		t.Errorf("served %+v, want %+v", found.Dishes[0].Served, want)
	}

	// A broken file is said to be one, and doesn't stop a search.
	if err := os.WriteFile(filepath.Join(past.Dir, "2026-12-02.json.gz"), []byte("broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := get("?day=2026-12-02", nil); code != http.StatusInternalServerError {
		t.Errorf("a broken day: status %d", code)
	}
	if get("?find=soup", &found); found.Unreadable != 1 || found.Total != 1 {
		t.Errorf("a search with a broken day: %+v", found)
	}
}

// Many dishes, on many menus: the answer lists only so many of each, and says how many there are.
func TestSavedLimits(t *testing.T) {
	store, err := menu.Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	days := map[string]menu.Day{}
	for i := range 150 {
		days[start.AddDate(0, 0, i).Format(time.DateOnly)] = menu.Day{Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Fries")}, {Name: menu.Same(fmt.Sprint("Dish ", i))}}}}
	}
	store.Replace("a", "2026-01-01", "2026-12-31", days)
	got := (&Page{Store: store, Catalog: &catalog.Catalog{}}).find("", "")
	if got.Total != 151 || len(got.Dishes) != maxFound || got.Dishes[0].Name.EN != "Fries" || got.Dishes[0].Times != 150 || len(got.Dishes[0].Served) != maxServed || got.Dishes[0].First != "2026-01-01" {
		t.Errorf("%d dishes, %d listed, first %s on %d menus since %s, %d listed", got.Total, len(got.Dishes), got.Dishes[0].Name.EN, got.Dishes[0].Times, got.Dishes[0].First, len(got.Dishes[0].Served))
	}
}

// What is stored has yesterday's sizes until today's are measured.
func TestStored(t *testing.T) {
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	store.Replace("a", "2026-12-24", "2026-12-24", map[string]menu.Day{"2026-12-24": {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same("Soup")}}}}})
	p := &Page{Store: store, Photos: &photos.Handler{Dir: dir}, Catalog: &catalog.Catalog{}}
	now := time.Date(2026, 12, 24, 0, 2, 0, 0, time.UTC)
	snap := monitor.Snapshot{Days: map[string]monitor.Day{
		"2026-12-23": {SyncChains: 3, Storage: &monitor.Storage{Menus: 440 << 10, Archive: 3 << 20, Photos: 2 << 30, Other: 100}},
		"2026-12-24": {},
	}}
	rows := p.stored(snap, now)
	for i, want := range []string{"1 day, 24.12.2026 to 24.12.2026|440 KiB", "nothing yet|3 MiB", "0 files, for the dishes on the menus|2.0 GiB", "0 names, and what they stand for|", "3 chains, encrypted: only the visitors' devices can read them|", "totals of 2 days, as shown on this page|"} {
		if got := rows[i].Holds + "|" + rows[i].Size; got != want {
			t.Errorf("%s: %q, want %q", rows[i].Name, got, want)
		}
	}
}

// The CPU's use is mostly far below 1%: the chart's numbers are fine enough to show it.
func TestCPUPercent(t *testing.T) {
	if got := cpuPercent(0.0126); got != 0.021 {
		t.Errorf("0.0126 s in a minute: %v%%", got)
	}
}
