package web

import (
	"bytes"
	"compress/gzip"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
)

// What is compressed is the same as what isn't, and only for those who can read it. And a page kept
// for all links to its dishes is the one that would be made for each of them.
func TestCompressed(t *testing.T) {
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
	today := now.Format(time.DateOnly)
	soup := menu.Dish{Name: menu.Text{EN: "Soup <of> the day", DE: "Tagessuppe"}, Prices: menu.Prices{Student: 6.5}}
	canteen := cat.Canteens[0].ID
	store.Replace(canteen, today, today, map[string]menu.Day{today: {Lunch: menu.Meal{Dishes: []menu.Dish{soup}}}})
	s := &Server{Zone: zone, Store: store, Catalog: cat, Photos: http.NotFoundHandler(), Log: slog.Default(), Domain: "mensa.example"}
	h := s.Handler()
	get := func(target, accept string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", target, nil)
		if accept != "" {
			r.Header.Set("Accept-Encoding", accept)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d", target, w.Code)
		}
		return w
	}
	dish := "/?day=" + today + "&meal=lunch&dish=" + dishID(canteen, soup.Name.DE, soup.Name.EN)
	for _, target := range []string{"/", "/?day=" + today, dish, dish + "&lang=de", "/?dish=00000000", "/?day=foo", "/static/app.js", "/static/app.css", "/sw.js"} {
		plain := get(target, "")
		if plain.Header().Get("Content-Encoding") != "" {
			t.Errorf("%s: compressed for someone who didn't ask for it", target)
		}
		if got := get(target, "br, gzip;q=0").Header().Get("Content-Encoding"); got != "" {
			t.Errorf("%s: %q for someone who refuses gzip", target, got)
		}
		packed := get(target, "gzip, deflate, br, zstd")
		if packed.Header().Get("Content-Encoding") != "gzip" || packed.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatalf("%s: headers %v", target, packed.Header())
		}
		if plain.Header().Get("ETag") != "" && plain.Header().Get("ETag") == packed.Header().Get("ETag") {
			t.Errorf("%s: the same ETag for both", target)
		}
		z, err := gzip.NewReader(packed.Body)
		if err != nil {
			t.Fatalf("%s: %v", target, err)
		}
		z.Multistream(false) // browsers read no more than the first
		text, err := io.ReadAll(z)
		if err != nil {
			t.Fatalf("%s: %v", target, err)
		}
		if !bytes.Equal(text, plain.Body.Bytes()) {
			t.Errorf("%s: another text when compressed", target)
		}
	}

	page := get(dish, "").Body.String()
	data := s.buildPage(pageLang, today, "lunch", now)
	data.SiteURL = "https://mensa.example"
	data.dishPreview(dishID(canteen, soup.Name.DE, soup.Name.EN), "")
	if want, err := s.render(data); err != nil || page != string(want) {
		t.Errorf("the page of a dish isn't the one made for it alone (%v)", err)
	}
	if !strings.Contains(page, `<meta property="og:title" content="Soup &lt;of&gt; the day">`) {
		t.Error("no preview of the dish")
	}
}

// While one page is made, the others can still be had.
func TestPagesDontWaitForEachOther(t *testing.T) {
	var r rendered
	changes := func() uint64 { return 0 }
	started, finish, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		_, _ = r.get("slow", time.Now(), changes, func() (*renderedPage, error) {
			close(started)
			<-finish
			return &renderedPage{}, nil
		})
	}()
	<-started
	got := make(chan struct{})
	go func() {
		_, _ = r.get("other", time.Now(), changes, func() (*renderedPage, error) { return &renderedPage{}, nil })
		close(got)
	}()
	select {
	case <-got:
	case <-time.After(5 * time.Second):
		t.Error("waited for another page")
	}
	close(finish)
	<-done
}
