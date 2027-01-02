package admin

import (
	"crypto/rand"
	"crypto/rsa"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
)

// Without a valid login, every address of the page answers the same and does nothing, and so does
// every button with a login but pressed from another website. The addresses are read from the code,
// so a new one is tested as well.
func TestNothingWithoutLogin(t *testing.T) {
	dir := t.TempDir()
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	keys := httptest.NewServer(&keyServer{keys: map[string]*rsa.PrivateKey{"k1": key}})
	defer keys.Close()
	restarts := 0
	p := &Page{Monitor: mon, Store: store, Photos: &photos.Handler{Dir: dir, Lookup: store.PhotoURL}, Catalog: &catalog.Catalog{}, Zone: time.UTC,
		Log: slog.New(slog.DiscardHandler), Restart: func() { restarts++ },
		Access: &Access{TeamDomain: keys.URL, AUD: "app", HTTP: keys.Client(), now: time.Now}}
	claims := map[string]any{"aud": []string{"app"}, "iss": keys.URL, "exp": time.Now().Add(time.Hour).Unix()}
	valid := sign(t, key, "k1", claims)
	ask := func(method, path, token string, header ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		if token != "" {
			r.Header.Set("Cf-Access-Jwt-Assertion", token)
		}
		if len(header) == 2 {
			r.Header.Set(header[0], header[1])
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(w, r)
		return w
	}

	paths := []string{"/admin/", "/admin/nothing"}
	for _, file := range []string{"admin.go", "manage.go"} {
		code, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, found := range regexp.MustCompile(`case "(/admin[^"]*)":`).FindAllSubmatch(code, -1) {
			paths = append(paths, string(found[1]))
		}
	}
	if all := strings.Join(paths, " ") + " "; len(paths) < 14 || !strings.Contains(all, "/admin/restart ") || !strings.Contains(all, "/admin/data.json ") {
		t.Fatalf("addresses found in the code: %v", paths)
	}
	for _, path := range paths {
		for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodDelete} {
			for what, token := range map[string]string{"none": "", "made up": "a.b.c", "signed by another": sign(t, other, "k1", claims), "cut": valid[:len(valid)-4]} {
				if w := ask(method, path, token); w.Code != http.StatusForbidden || w.Body.String() != "Forbidden\n" {
					t.Errorf("%s %s, token %s: status %d, %.60q", method, path, what, w.Code, w.Body)
				}
			}
		}
		if w := ask(http.MethodPost, path, valid, "Sec-Fetch-Site", "cross-site"); w.Code != http.StatusForbidden {
			t.Errorf("POST %s from another website: status %d", path, w.Code)
		}
	}
	if restarts != 0 {
		t.Fatal("restarted")
	}
	// With the login, they work: the token was what was missing.
	if code := ask(http.MethodGet, "/admin", valid).Code; code != http.StatusOK {
		t.Errorf("with the login: status %d", code)
	}
	if code := ask(http.MethodGet, "/admin/restart", valid).Code; code != http.StatusNotFound || restarts != 0 {
		t.Errorf("opening the address of a button: status %d, %d restarts", code, restarts)
	}
	if code := ask(http.MethodPost, "/admin/restart", valid).Code; code != http.StatusAccepted || restarts != 1 {
		t.Errorf("restart: status %d, %d restarts", code, restarts)
	}
	p.Restart = nil
	if code := ask(http.MethodPost, "/admin/restart", valid).Code; code != http.StatusNotFound || strings.Contains(ask(http.MethodGet, "/admin", valid).Body.String(), "h-restart") {
		t.Errorf("without restarts: status %d", code)
	}
}
