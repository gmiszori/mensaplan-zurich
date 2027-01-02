package web

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
)

// A dish with an allergen name that nobody decided on says "more allergens" and never the name; once decided, the
// pages change at once, also those kept, and so do the hashes that saved copies are checked with.
func TestUnknownAllergenNames(t *testing.T) {
	zone, _ := time.LoadLocation("Europe/Zurich")
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	names, err := menu.OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().In(zone)
	today := now.Format(time.DateOnly)
	const name = `Zimt"><script>alert(1)</script>`
	store.Replace(cat.Canteens[0].ID, today, today, map[string]menu.Day{today: {Lunch: menu.Meal{Dishes: []menu.Dish{
		{Name: menu.Same("Both"), Allergens: []string{"milk"}, UnknownAllergens: []string{name}},
		{Name: menu.Same("Only"), UnknownAllergens: []string{name}},
		{Name: menu.Same("Plain"), Allergens: []string{"milk"}},
	}}}})
	if _, err := names.Note(name, "ETH", cat.Canteens[0].ID, "Both", now); err != nil {
		t.Fatal(err)
	}
	s := &Server{Zone: zone, Store: store, Allergens: names, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(), Domain: "mensa.example"}
	h := s.Handler()
	get := func(path string) string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w.Body.String()
	}
	dish := func(page, of string) string {
		return regexp.MustCompile(`(?s)<li class="dish"[^>]*data-name="` + of + `".*?</li>`).FindString(page)
	}
	page, hashes := get("/"), get("/api/days")
	if strings.Contains(page, "Zimt") {
		t.Error("the page shows a name nobody decided on")
	}
	if d := dish(page, "Both"); !strings.Contains(d, `data-allergens="milk"`) || !strings.Contains(d, `<span lang="de">Milch</span>, <span class="more-allergens"><span lang="en">more allergens</span><span lang="de">weitere Allergene</span></span></dd>`) {
		t.Errorf("a dish with a known and an open one: %s", d)
	}
	if d := dish(page, "Only"); !strings.Contains(d, `data-allergens=""`) || strings.Contains(d, "more-allergens") || !strings.Contains(d, "Allergens unknown") {
		t.Errorf("a dish with only an open one: %s", d)
	}
	if d := dish(page, "Plain"); strings.Contains(d, "more-allergens") {
		t.Errorf("a dish with known ones only: %s", d)
	}

	key := names.List()[0].Key
	if err := names.Decide(key, menu.NewID(key), menu.Text{EN: "<b>Cinnamon</b>", DE: "Zimt"}); err != nil {
		t.Fatal(err)
	}
	page = get("/")
	const shown = `<span lang="en">&lt;b&gt;Cinnamon&lt;/b&gt;</span><span lang="de">Zimt</span>`
	if !strings.Contains(page, `value="`+menu.NewID(key)+`" aria-pressed="false">`+shown) {
		t.Error("the new allergen isn't in the filter")
	}
	if d := dish(page, "Both"); !strings.Contains(d, `data-allergens="milk `+menu.NewID(key)+`"`) || !strings.Contains(d, "Milk, &lt;b&gt;Cinnamon") || strings.Contains(d, "more-allergens") {
		t.Errorf("decided: %s", d)
	}
	if get("/api/days") == hashes {
		t.Error("the saved copies of the day still count as current")
	}

	if err := names.Decide(key, menu.NoAllergen, menu.Text{}); err != nil {
		t.Fatal(err)
	}
	if page = get("/"); strings.Contains(page, "Cinnamon") || strings.Contains(dish(page, "Both"), "more-allergens") {
		t.Error("what isn't an allergen still shows")
	}
}
