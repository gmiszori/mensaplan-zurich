package archive

import (
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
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
	if bytes, days, err := a.Size(); err != nil || days != 2 || bytes == 0 {
		t.Errorf("size %d, %d days, %v", bytes, days, err)
	}
}
