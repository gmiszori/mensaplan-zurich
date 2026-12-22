package chains

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/puzzle"
)

const testBits = 6

var (
	id    = strings.Repeat("ab", 16)
	other = strings.Repeat("cd", 16)
	blob  = base64.RawURLEncoding.EncodeToString(make([]byte, 64)) // stands in for encrypted settings
)

func newHandler(t *testing.T, now *time.Time) *Handler {
	t.Helper()
	h := &Handler{Dir: t.TempDir(), Bits: testBits, now: func() time.Time { return *now }}
	h.init()
	return h
}

type answer struct {
	code int
	body map[string]any
}

func call(h *Handler, method, path string, body any, header ...string) answer {
	var r *http.Request
	if body == nil {
		r = httptest.NewRequest(method, path, nil)
	} else {
		raw, _ := json.Marshal(body)
		r = httptest.NewRequest(method, path, strings.NewReader(string(raw)))
	}
	if len(header) == 2 {
		r.Header.Set(header[0], header[1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	a := answer{code: w.Code}
	_ = json.Unmarshal(w.Body.Bytes(), &a.body)
	return a
}

// solved is a push setting up a chain, with its puzzle solved.
func solved(h *Handler, id string) map[string]any {
	ch := call(h, http.MethodGet, "/api/sync/challenge", nil)
	c, _ := ch.body["c"].(string)
	return map[string]any{"id": id, "rev": 0, "data": blob, "c": c, "n": puzzle.Solve(c, testBits)}
}

func TestSync(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)

	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}); a.code != http.StatusNotFound {
		t.Errorf("pull of no chain: %d", a.code)
	}
	// Setting up a chain costs a puzzle.
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 0, "data": blob}); a.code != http.StatusForbidden {
		t.Errorf("new chain without a puzzle: %d", a.code)
	}
	if a := call(h, http.MethodPost, "/api/sync/push", solved(h, id)); a.code != http.StatusOK || a.body["rev"] != 1.0 {
		t.Fatalf("new chain: %d %v", a.code, a.body)
	}
	if h.Count() != 1 {
		t.Errorf("count %d", h.Count())
	}
	// Only the day of the last use is kept.
	if info, _ := os.Stat(filepath.Join(h.Dir, id+".json")); !info.ModTime().Equal(time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("file time %v, want the day", info.ModTime().UTC())
	}
	a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id})
	if a.code != http.StatusOK || a.body["rev"] != 1.0 || a.body["data"] != blob {
		t.Errorf("pull: %d %v", a.code, a.body)
	}
	// A change names the version it changes; another device's change in between is a conflict,
	// answered with the chain as it is now.
	changed := base64.RawURLEncoding.EncodeToString(make([]byte, 80))
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 1, "data": changed}); a.code != http.StatusOK || a.body["rev"] != 2.0 {
		t.Errorf("push: %d %v", a.code, a.body)
	}
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 1, "data": blob}); a.code != http.StatusConflict || a.body["rev"] != 2.0 || a.body["data"] != changed {
		t.Errorf("stale push: %d %v", a.code, a.body)
	}
	// Setting up a chain that exists already: a conflict too.
	if a := call(h, http.MethodPost, "/api/sync/push", solved(h, id)); a.code != http.StatusConflict {
		t.Errorf("second set-up: %d", a.code)
	}
	// A change to a chain that doesn't exist (any more).
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": other, "rev": 3, "data": blob}); a.code != http.StatusNotFound {
		t.Errorf("push to no chain: %d", a.code)
	}
	for name, body := range map[string]map[string]any{
		"short id":        {"id": "abc"},
		"id not hex":      {"id": strings.Repeat("zz", 16)},
		"a path":          {"id": "../" + id},
		"data not base64": {"id": id, "rev": 2, "data": "not base64!"},
		"data too short":  {"id": id, "rev": 2, "data": "AAAA"},
		"data too large":  {"id": id, "rev": 2, "data": strings.Repeat("A", MaxData+4)},
	} {
		path := "/api/sync/push"
		if _, ok := body["data"]; !ok {
			path = "/api/sync/pull"
		}
		if a := call(h, http.MethodPost, path, body); a.code < 400 {
			t.Errorf("%s: %d", name, a.code)
		}
	}
	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}, "Sec-Fetch-Site", "cross-site"); a.code != http.StatusForbidden {
		t.Errorf("cross-site: %d", a.code)
	}
	// Full: no new chains, the others still work.
	h.count = MaxChains
	if a := call(h, http.MethodPost, "/api/sync/push", solved(h, other)); a.code != http.StatusServiceUnavailable {
		t.Errorf("new chain when full: %d", a.code)
	}
	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}); a.code != http.StatusOK {
		t.Errorf("pull when full: %d", a.code)
	}
}

func TestExpire(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(t, &now)
	for _, chain := range []string{id, other} {
		if a := call(h, http.MethodPost, "/api/sync/push", solved(h, chain)); a.code != http.StatusOK {
			t.Fatalf("new chain: %d", a.code)
		}
	}
	// One is used again five months later, the other not; a month after that, the unused one
	// is gone.
	now = now.AddDate(0, 5, 0)
	call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id})
	now = now.AddDate(0, 1, 5)
	if err := h.expire(); err != nil {
		t.Fatal(err)
	}
	if h.Count() != 1 {
		t.Errorf("%d chains, want 1", h.Count())
	}
	if _, err := os.Stat(filepath.Join(h.Dir, other+".json")); !os.IsNotExist(err) {
		t.Error("an unused chain is still there")
	}
	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}); a.code != http.StatusOK {
		t.Errorf("the used chain: %d", a.code)
	}
	// Other files in the folder are left alone.
	stray := filepath.Join(h.Dir, "notes.txt")
	_ = os.WriteFile(stray, nil, 0o600)
	_ = os.Chtimes(stray, now.AddDate(-2, 0, 0), now.AddDate(-2, 0, 0))
	_ = h.expire()
	if _, err := os.Stat(stray); err != nil {
		t.Error("a file not a chain's was deleted")
	}
}

func TestCreateLimit(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(t, &now)
	created := 0
	for i := range 40 {
		chain := strings.Repeat("0", 30) + string("0123456789abcdef"[i/16]) + string("0123456789abcdef"[i%16])
		if call(h, http.MethodPost, "/api/sync/push", solved(h, chain)).code == http.StatusOK {
			created++
		}
	}
	if created != 30 {
		t.Errorf("%d chains set up at once, want the burst of 30", created)
	}
}

// Opened hears of each chain once a day, on its first pull or push, and whether it is new.
func TestOpened(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)
	var opened, created int
	h.Opened = func(isNew bool) {
		opened++
		if isNew {
			created++
		}
	}
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id})
	call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 1, "data": blob})
	if opened != 1 || created != 1 {
		t.Errorf("day of creation: %d opened, %d new", opened, created)
	}
	now = now.AddDate(0, 0, 1)
	call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 2, "data": blob})
	call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id})
	now = now.AddDate(0, 0, 1)
	call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id})
	call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": other}) // no chain
	if opened != 3 || created != 1 {
		t.Errorf("two days later: %d opened, %d new", opened, created)
	}
}

// A path is made only of a chain's ID: anything else is refused where the path is built.
func TestPathOnlyOfIDs(t *testing.T) {
	h := &Handler{Dir: t.TempDir()}
	for _, id := range []string{"../x", "", strings.Repeat("a", 31), strings.Repeat("A", 32), strings.Repeat("a", 32) + "/"} {
		if _, err := h.path(id); err == nil {
			t.Errorf("path of %q", id)
		}
	}
	if _, err := h.path(strings.Repeat("a", 32)); err != nil {
		t.Error(err)
	}
}
