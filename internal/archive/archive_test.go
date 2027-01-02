package archive

import (
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"mensaplan/internal/menu"
)

func day(name string) map[string]menu.Day {
	return map[string]menu.Day{"polyterrasse": {Lunch: menu.Meal{From: "11:00", To: "14:00", Dishes: []menu.Dish{{Name: menu.Text{EN: name, DE: name}}}}}}
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

func TestSave(t *testing.T) {
	a := &Archive{Dir: filepath.Join(t.TempDir(), "archive")}
	if err := a.Save(map[string]map[string]menu.Day{"2026-12-20": day("Curry"), "2026-12-21": day("Risotto"), "../x": day("no")}); err != nil {
		t.Fatal(err)
	}
	if got := names(t, a.Dir); !slices.Equal(got, []string{"2026-12-20.json.gz", "2026-12-21.json.gz"}) {
		t.Errorf("files %v", got)
	}
	f, err := os.Open(filepath.Join(a.Dir, "2026-12-21.json.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var saved struct {
		Date     string
		Canteens map[string]menu.Day
	}
	if err := json.NewDecoder(z).Decode(&saved); err != nil {
		t.Fatal(err)
	}
	if saved.Date != "2026-12-21" || saved.Canteens["polyterrasse"].Lunch.Dishes[0].Name.EN != "Risotto" {
		t.Errorf("saved %+v", saved)
	}
}

// A day that can't be saved doesn't keep the days after it from being saved.
func TestSaveCarriesOn(t *testing.T) {
	a := &Archive{Dir: t.TempDir()}
	if err := a.Load(); err != nil {
		t.Fatal(err)
	}
	for _, date := range []string{"2026-12-20", "2026-12-22"} {
		if err := os.Mkdir(filepath.Join(a.Dir, date+".json.gz"), 0o755); err != nil { // in the way
			t.Fatal(err)
		}
	}
	err := a.Save(map[string]map[string]menu.Day{"2026-12-20": day("Curry"), "2026-12-21": day("Risotto"), "2026-12-22": day("Soup"), "2026-12-23": day("Pasta")})
	if err == nil || !strings.Contains(err.Error(), "2026-12-20: ") || !strings.Contains(err.Error(), "2026-12-22: ") {
		t.Errorf("error %v, want one that names both days", err)
	}
	for date, want := range map[string]bool{"2026-12-20": false, "2026-12-21": true, "2026-12-22": false, "2026-12-23": true} {
		_, err := a.Day(date)
		if (err == nil) != want || a.Served("polyterrasse", date).Lunch != want {
			t.Errorf("%s: %v, served %+v; want it saved: %v", date, err, a.Served("polyterrasse", date), want)
		}
	}
}
