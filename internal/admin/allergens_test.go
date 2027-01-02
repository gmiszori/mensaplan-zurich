package admin

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
)

// The names to decide on are a problem until they are, and the form decides only what it may.
func TestDecideAllergen(t *testing.T) {
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	mon.Logs = monitor.NewLogRing(slog.NewTextHandler(io.Discard, nil))
	store.MarkUpdated("eth", time.Now())
	store.MarkUpdated("food2050", time.Now())
	names, err := menu.OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if err != nil {
		t.Fatal(err)
	}
	mon.RecordRun(monitor.Run{Start: time.Now()})
	p := &Page{Monitor: mon, Photos: &photos.Handler{Dir: dir, Lookup: store.PhotoURL}, Store: store, Allergens: names,
		Catalog: &catalog.Catalog{Canteens: []catalog.Canteen{{ID: "poly", Name: "Polyterrasse"}}},
		Zone:    time.UTC, StaleAfter: time.Hour, Log: slog.New(slog.DiscardHandler)}
	page := func() string {
		w := httptest.NewRecorder()
		p.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/admin", nil))
		return w.Body.String()
	}
	post := func(form url.Values, header ...string) int {
		r := httptest.NewRequest(http.MethodPost, "/admin/allergen", strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if len(header) == 2 {
			r.Header.Set(header[0], header[1])
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(w, r)
		return w.Code
	}
	if html := page(); p.view().Problems || !strings.Contains(html, "None so far") {
		t.Fatal("without names, something needs a look")
	}
	const name = `Zimt"><script>`
	for _, n := range []string{"Hühnerei", name} {
		if _, err := names.Note(n, "ETH", "poly", "Omelette", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	html := page()
	for _, want := range []string{"<strong>2 unknown allergen names</strong>", "ETH, Polyterrasse: Omelette", "Zimt&#34;&gt;&lt;script&gt;"} {
		if !strings.Contains(html, want) {
			t.Errorf("the page lacks %q", want)
		}
	}
	if !p.view().Problems || strings.Contains(html, name) {
		t.Error("open names are no problem, or a name isn't escaped")
	}

	key := strings.ToLower(name)
	zimt := menu.NewID(key)
	long := strings.Repeat("ä", 40)
	for _, c := range []struct {
		form url.Values
		want int
	}{
		{url.Values{"name": {"hühnerei"}, "as": {"chicken"}}, http.StatusBadRequest},
		{url.Values{"name": {"kiwi"}, "as": {"eggs"}}, http.StatusBadRequest},
		{url.Values{"name": {key}, "as": {zimt}, "en": {"Cinnamon"}}, http.StatusBadRequest},
		{url.Values{"name": {"hühnerei"}, "as": {"eggs"}}, http.StatusNoContent},
		{url.Values{"name": {key}, "as": {zimt}, "en": {long}, "de": {long}}, http.StatusNoContent}, // the longest there may be
	} {
		if got := post(c.form); got != c.want {
			t.Errorf("%v: status %d, want %d", c.form, got, c.want)
		}
	}
	// Another website can't decide with the operator's login.
	if got := post(url.Values{"name": {"hühnerei"}, "as": {"none"}}, "Sec-Fetch-Site", "cross-site"); got != http.StatusForbidden {
		t.Errorf("from another site: status %d", got)
	}
	if v := p.view(); v.Problems || v.OpenAllergens != 0 || len(v.Allergens) != 2 {
		t.Errorf("all decided: problems %v, %d open of %d", v.Problems, v.OpenAllergens, len(v.Allergens))
	}
	if ids, more := names.Of(menu.Dish{UnknownAllergens: []string{"Hühnerei"}}); more || strings.Join(ids, " ") != "eggs" {
		t.Errorf("decided: %v %v", ids, more)
	}
}
