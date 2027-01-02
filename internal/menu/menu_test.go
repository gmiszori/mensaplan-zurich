package menu

import (
	"math"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"
)

func TestTidyName(t *testing.T) {
	for in, want := range map[string]string{
		"PASTA WITH RED PESTO":     "Pasta with Red Pesto",
		"CHILI-SIN-CARNE":          "Chili-Sin-Carne",
		"Seitan Stroganoff":        "Seitan Stroganoff",
		"food market  bowl":        "food market bowl",
		"KÄSESPÄTZLE MIT ZWIEBELN": "Käsespätzle mit Zwiebeln",
	} {
		if got := TidyName(in); got != want {
			t.Errorf("TidyName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestClosed(t *testing.T) {
	for name, want := range map[string]bool{
		"Geschlossen": true, "GESCHLOSSEN!": true, " closed ": true, "- Geschlossen -": true,
		"": false, "Geschlossene Ravioli": false, "Dieses Angebot kommt bald wieder": false,
	} {
		if got := Closed(name); got != want {
			t.Errorf("Closed(%q) = %v", name, got)
		}
	}
}

func TestSoldByWeight(t *testing.T) {
	for _, c := range []struct {
		dish Dish
		want bool
	}{
		{Dish{Description: Text{EN: "Tomatensauce, Safran Risotto, Broccoli", DE: "Tomatensauce, Gnocchi, Broccoli, pro 100 gr."}}, true},
		{Dish{Description: Same("Kartoffeln, Erbsen, pro 100g")}, true},
		{Dish{Name: Same("Salad buffet per 100 g")}, true},
		{Dish{Description: Same("2.20 / 100 g")}, true},
		{Dish{Line: Same("Hot & Cold 100g")}, true},
		{Dish{Description: Same("Burger with 100 g beef")}, false},
		{Dish{Description: Same("Steak, 1100 g, pro 1000 g")}, false},
		{Dish{Name: Same("Soup"), Line: Same("Street")}, false},
	} {
		if got := SoldByWeight(c.dish); got != c.want {
			t.Errorf("SoldByWeight(%+v) = %v", c.dish, got)
		}
	}
}

func TestLineName(t *testing.T) {
	for in, want := range map[string]string{
		"STREET ABEND":          "STREET",
		"garden am Abend":       "garden",
		"Classic Vegan Abend":   "Classic Vegan",
		"Yin `n` Yang      Bar": "Yin `n` Yang Bar",
		" Tofu Cashew Bowl":     "Tofu Cashew Bowl",
		"Abendkarte":            "Abendkarte",
		"POLY-BOWLS":            "POLY-BOWLS",
	} {
		if got := LineName(in); got != want {
			t.Errorf("LineName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAllergenSet(t *testing.T) {
	got := AllergenSet([]string{"milk, lactose", "gluten wheat", "soybeans", "almond", "histamine", "milk"})
	want := []string{"gluten", "soy", "milk", "nuts"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("AllergenSet = %v, want %v", got, want)
	}
}

// The plain names of the allergens, in both languages: a name that isn't known is a dish shown
// without its allergen.
func TestAllergenNames(t *testing.T) {
	for id, names := range map[string][]string{
		"gluten":      {"Gluten", "Weizen", "Roggen", "Gerste", "Hafer", "oat", "Oats", "Dinkel", "Cereals containing gluten"},
		"crustaceans": {"Crustacean", "Krebstiere"},
		"eggs":        {"Ei", " EI ", "Eier", "Egg", "Eggs"},
		"fish":        {"Fish", "Fisch"},
		"peanuts":     {"Peanut", "Erdnuss", "Erdnüsse"},
		"soy":         {"Soybean", "Sojabohne", "Sojabohnen"},
		"milk":        {"Milch", "Laktose"},
		"nuts": {"Nut", "treeNuts", "Tree nuts", "Nuss", "Hartschalenobst", "Mandel", "Mandeln", "Almonds", "Haselnuss", "Haselnüsse", "Hazelnuts",
			"Walnuss", "Walnüsse", "Baumnuss", "Walnuts", "Cashewnuss", "Cashewnüsse", "Pekannüsse", "Paranüsse", "Pistazien", "Macadamianüsse", "queenslandNut"},
		"celery":    {"Sellerie"},
		"mustard":   {"Senf"},
		"sesame":    {"Sesam"},
		"sulphites": {"Sulphite", "Sulphur dioxide and sulphites", "Schwefeldioxid"},
		"lupin":     {"Lupine", "Lupinen", "Lupins"},
		"molluscs":  {"Mollusc", "Weichtiere"},
	} {
		for _, name := range names {
			if got, _ := Allergen(name); got != id {
				t.Errorf("Allergen(%q) = %q, want %q", name, got, id)
			}
		}
	}
	for alias, id := range allergenAliases {
		if !slices.Contains(Allergens, id) {
			t.Errorf("%q stands for %q, which isn't an allergen", alias, id)
		}
	}
	if got := UnknownAllergens([]string{"Ei", "Histamine", "Zimt", ""}); !reflect.DeepEqual(got, []string{"Zimt", ""}) {
		t.Errorf("unknown: %q", got)
	}
}

func TestStoreReplaceAndReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "menus.json")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	dish := Dish{Name: Same("Soup")}
	s.Replace("a", "2026-10-26", "2026-11-01", map[string]Day{
		"2026-10-26": {Lunch: Meal{Dishes: []Dish{dish}}},
		"2026-10-27": {Lunch: Meal{Dishes: []Dish{dish}}},
	})
	// A later refresh without Tuesday removes Tuesday.
	s.Replace("a", "2026-10-26", "2026-11-01", map[string]Day{
		"2026-10-26": {Lunch: Meal{Dishes: []Dish{dish}}},
	})
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	again, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Dates(); !reflect.DeepEqual(got, []string{"2026-10-26"}) {
		t.Errorf("dates after reload = %v", got)
	}
}

// A page render reads a day's menus while a refresh replaces them; run with -race.
func TestOnWhileReplacing(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	days := map[string]Day{"2026-10-26": {Lunch: Meal{Dishes: []Dish{{Name: Same("Soup")}}}}}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 1000 {
			s.Replace("a", "2026-10-26", "2026-10-26", days)
		}
	}()
	for {
		select {
		case <-done:
			return
		default:
			_ = s.On("2026-10-26")["a"]
		}
	}
}

func TestPruneForgetsOldPhotos(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	photo := func(url string) map[string]Day {
		return map[string]Day{"2026-10-26": {Lunch: Meal{Dishes: []Dish{{Name: Same("Soup"), Photo: url}}}}}
	}
	s.Replace("a", "2026-10-26", "2026-10-26", photo("https://example.com/old.jpg"))
	s.Replace("a", "2026-10-26", "2026-10-26", photo("https://example.com/new.jpg"))
	if past := s.Past("2026-10-01"); len(past) != 0 {
		t.Errorf("past menus %v, want none before", past)
	}
	s.Prune("2026-10-01")
	if _, ok := s.PhotoURL(PhotoKey("https://example.com/old.jpg")); ok {
		t.Error("photo of a replaced dish is still known")
	}
	if _, ok := s.PhotoURL(PhotoKey("https://example.com/new.jpg")); !ok {
		t.Error("photo of a current dish is unknown")
	}
	// Past has the days that pruning forgets, for the archive.
	past := s.Past("2026-10-27")
	s.Prune("2026-10-27")
	if len(past) != 1 || past["2026-10-26"]["a"].Lunch.Dishes[0].Name.EN != "Soup" || len(s.Dates()) != 0 {
		t.Errorf("past menus %v, left after pruning %v", past, s.Dates())
	}
}

// Files written by older code still open, brought up to date by the migrations.
func TestOpenOldFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "menus.json")
	old := `{"days":{"2026-10-26":{"a":{"lunch":{"dishes":[{"name":{"en":"Soup","de":"Suppe"},"prices":{"student":5}}]}}}},
		"details":{"https://example.com/dish":{"prices":{"student":9}}}}`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if s.data.Version != storeVersion {
		t.Errorf("version %d, want %d", s.data.Version, storeVersion)
	}
	if _, ok := s.CachedDetail("https://example.com/dish"); ok {
		t.Error("detail pages cached without nutrition should be read again")
	}
	if got := s.data.Days["2026-10-26"]["a"].Lunch.Dishes; len(got) != 1 || got[0].Name.EN != "Soup" {
		t.Errorf("menus lost: %+v", got)
	}

	// A file from newer code (after a rollback) opens as it is.
	newer := `{"version":99,"days":{},"details":{"https://example.com/dish":{"prices":{"student":9}}},"future":true}`
	if err := os.WriteFile(path, []byte(newer), 0o600); err != nil {
		t.Fatal(err)
	}
	if s, err = Open(path); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.CachedDetail("https://example.com/dish"); !ok {
		t.Error("a newer file lost its cached details")
	}
}

// An unreadable menus.json (cut short by a crash or a full disk, say) doesn't stop the server:
// it is moved aside, and the store starts empty.
func TestOpenUnreadableFile(t *testing.T) {
	for name, content := range map[string]string{
		"garbage":          "not json",
		"cut short":        `{"version":1,"days":{"2026-12-07":{"a":{"lunch":`,
		"negative version": `{"version":-1}`,
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "menus.json")
			if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
			s, err := Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if len(s.Dates()) != 0 {
				t.Errorf("dates %v, want none", s.Dates())
			}
			moved := s.Moved()
			if kept, err := os.ReadFile(moved); err != nil || string(kept) != content {
				t.Errorf("the unreadable file was not kept at %q: %v", moved, err)
			}
			if err := s.Save(); err != nil {
				t.Fatal(err)
			}
			again, err := Open(path)
			if err != nil || again.Moved() != "" {
				t.Errorf("reopening the saved file: moved %q, err %v", again.Moved(), err)
			}
		})
	}
}

func TestInPortion(t *testing.T) {
	n := &Nutrition{Per100g: Nutrients{"energy": 130.4, "salt": 0}, PortionGrams: 350}
	if got := n.InPortion(); len(got) != 2 || math.Round(got["energy"]*10) != 4564 || got["salt"] != 0 {
		t.Errorf("in 350 g: %v", got)
	}
}

func TestWeekStart(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	for _, c := range []struct{ day, monday string }{
		{"2026-12-21", "2026-12-21"}, {"2026-12-23", "2026-12-21"}, {"2026-12-27", "2026-12-21"}, {"2027-01-01", "2026-12-28"},
	} {
		d, _ := time.ParseInLocation(time.DateOnly, c.day, zone)
		if got := WeekStart(d.Add(15 * time.Hour)).Format(time.DateOnly); got != c.monday {
			t.Errorf("WeekStart(%s) = %s, want %s", c.day, got, c.monday)
		}
	}
}

// What isn't a date, in a damaged file, is no day with menus.
func TestDamagedDates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "menus.json")
	day := `{"a":{"lunch":{"dishes":[{"name":{"en":"Soup"}}]}}}`
	if err := os.WriteFile(path, []byte(`{"version":1,"days":{"2026-12-1~":`+day+`,"2026-02-30":`+day+`,"2026-12-16":`+day+`}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Dates(); !reflect.DeepEqual(got, []string{"2026-12-16"}) {
		t.Errorf("dates %q, want the real one only", got)
	}
}
