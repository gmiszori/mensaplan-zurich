package chains

import (
	"context"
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
	// One is used again two months later, the other not; a month after that, the unused one
	// is gone.
	now = now.AddDate(0, 2, 0)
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

// waiting starts a device waiting for a change of the chain after rev, and returns where its
// answer comes, once it is in line.
func waiting(t *testing.T, url, id string, rev int) <-chan answer {
	t.Helper()
	out := make(chan answer, 1)
	go func() {
		raw, _ := json.Marshal(map[string]any{"id": id, "rev": rev})
		resp, err := http.Post(url+"/api/sync/wait", "application/json", strings.NewReader(string(raw)))
		if err != nil {
			out <- answer{}
			return
		}
		defer resp.Body.Close()
		a := answer{code: resp.StatusCode}
		_ = json.NewDecoder(resp.Body).Decode(&a.body)
		out <- a
	}()
	return out
}

// inLine waits until n devices are waiting.
func inLine(t *testing.T, h *Handler, n int) {
	t.Helper()
	for range 500 {
		h.mu.Lock()
		got := h.waiting
		h.mu.Unlock()
		if got == n {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("never %d devices waiting", n)
}

// A device waiting hears of another's change at once, one that missed a change right away, and
// one with nothing to hear that there was none. Waiting outlasts the server's ReadTimeout.
func TestWait(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)
	site := httptest.NewUnstartedServer(h)
	site.Config.ReadTimeout = 100 * time.Millisecond
	site.Start()
	defer site.Close()

	if a := <-waiting(t, site.URL, id, 1); a.code != http.StatusNotFound {
		t.Errorf("waiting for no chain: %d", a.code)
	}
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	call(h, http.MethodPost, "/api/sync/push", solved(h, other))
	first, second, elsewhere := waiting(t, site.URL, id, 1), waiting(t, site.URL, id, 1), waiting(t, site.URL, other, 1)
	inLine(t, h, 3)
	time.Sleep(300 * time.Millisecond) // past the ReadTimeout
	inLine(t, h, 3)
	changed := base64.RawURLEncoding.EncodeToString(make([]byte, 80))
	call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": 1, "data": changed})
	for _, device := range []<-chan answer{first, second} {
		if a := <-device; a.code != http.StatusOK || a.body["rev"] != 2.0 || a.body["data"] != changed {
			t.Errorf("told of a change: %d %v", a.code, a.body)
		}
	}
	inLine(t, h, 1)
	select {
	case a := <-elsewhere:
		t.Errorf("a device of another chain was told: %d %v", a.code, a.body)
	default:
	}
	// A change missed: no waiting.
	if a := <-waiting(t, site.URL, id, 1); a.code != http.StatusOK || a.body["rev"] != 2.0 {
		t.Errorf("behind already: %d %v", a.code, a.body)
	}
	// The server stops: the devices are sent away.
	close(h.closing)
	if a := <-elsewhere; a.code != http.StatusTooManyRequests {
		t.Errorf("when the server stops: %d", a.code)
	}
	inLine(t, h, 0)
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.lines) != 0 {
		t.Errorf("%d lines left with no one in them", len(h.lines))
	}
}

func TestWaitWithoutChange(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)
	h.waitFor = 20 * time.Millisecond
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	if a := call(h, http.MethodPost, "/api/sync/wait", map[string]any{"id": id, "rev": 1}); a.code != http.StatusNoContent {
		t.Errorf("no change: %d", a.code)
	}
}

// Only so many devices wait, of one chain and overall; one that leaves makes room.
func TestWaitLimits(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)
	site := httptest.NewServer(h)
	defer site.Close()
	defer close(h.closing)
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	call(h, http.MethodPost, "/api/sync/push", solved(h, other))
	ctx, leave := context.WithCancel(t.Context())
	defer leave()
	raw, _ := json.Marshal(map[string]any{"id": id, "rev": 1})
	r, _ := http.NewRequestWithContext(ctx, http.MethodPost, site.URL+"/api/sync/wait", strings.NewReader(string(raw)))
	go func() {
		if resp, err := http.DefaultClient.Do(r); err == nil {
			resp.Body.Close()
		}
	}()
	for range MaxWaitingPerChain - 1 {
		waiting(t, site.URL, id, 1)
	}
	inLine(t, h, MaxWaitingPerChain)
	if a := <-waiting(t, site.URL, id, 1); a.code != http.StatusTooManyRequests {
		t.Errorf("one device too many: %d", a.code)
	}
	leave()
	inLine(t, h, MaxWaitingPerChain-1)
	waiting(t, site.URL, id, 1)
	inLine(t, h, MaxWaitingPerChain)

	h.mu.Lock()
	h.waiting += MaxWaiting - MaxWaitingPerChain
	h.mu.Unlock()
	if a := <-waiting(t, site.URL, other, 1); a.code != http.StatusTooManyRequests {
		t.Errorf("one device too many of all chains: %d", a.code)
	}
	// It can still ask whether it missed a change.
	if a := <-waiting(t, site.URL, other, 0); a.code != http.StatusOK {
		t.Errorf("behind, when full: %d", a.code)
	}
}

// One chain changed over and over is refused, and leaves the others their share.
func TestChangeLimit(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(t, &now)
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	call(h, http.MethodPost, "/api/sync/push", solved(h, other))
	rev := 1
	for range 1000 {
		if call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": rev, "data": blob}).code == http.StatusOK {
			rev++
		}
	}
	if rev-1 != 30 {
		t.Errorf("%d changes at once, want the burst of 30", rev-1)
	}
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": other, "rev": 1, "data": blob}); a.code != http.StatusOK {
		t.Errorf("another chain's change: %d", a.code)
	}
	now = now.Add(4 * time.Second)
	if a := call(h, http.MethodPost, "/api/sync/push", map[string]any{"id": id, "rev": rev, "data": blob}); a.code != http.StatusOK {
		t.Errorf("a few seconds later: %d", a.code)
	}
}

// Nor can one chain be read, or waited for, so often that the others can't be.
func TestReadLimit(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(t, &now)
	call(h, http.MethodPost, "/api/sync/push", solved(h, id))
	call(h, http.MethodPost, "/api/sync/push", solved(h, other))
	answered := 0
	for i := range 2000 {
		target := "/api/sync/pull"
		if i%2 == 1 {
			target = "/api/sync/wait" // for another version than the device has, so it answers at once
		}
		if call(h, http.MethodPost, target, map[string]any{"id": id, "rev": 7}).code == http.StatusOK {
			answered++
		}
	}
	if answered != 120 {
		t.Errorf("%d answers at once, want the burst of 120", answered)
	}
	for _, target := range []string{"/api/sync/pull", "/api/sync/wait"} {
		if a := call(h, http.MethodPost, target, map[string]any{"id": other, "rev": 7}); a.code != http.StatusOK {
			t.Errorf("%s of another chain: %d", target, a.code)
		}
	}
	now = now.Add(time.Second)
	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}); a.code != http.StatusOK {
		t.Errorf("a second later: %d", a.code)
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

// Asking for chains that don't exist takes nothing from what all chains share.
func TestUnknownChainsTakeNothing(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 30, 0, 0, time.UTC)
	h := newHandler(t, &now)
	if a := call(h, http.MethodPost, "/api/sync/push", solved(h, id)); a.code != http.StatusOK {
		t.Fatalf("new chain: %d", a.code)
	}
	for range 1000 {
		for path, body := range map[string]map[string]any{
			"pull": {"id": other}, "wait": {"id": other, "rev": 1}, "push": {"id": other, "rev": 1, "data": blob},
		} {
			if a := call(h, http.MethodPost, "/api/sync/"+path, body); a.code != http.StatusNotFound {
				t.Fatalf("%s of no chain: %d", path, a.code)
			}
		}
	}
	if a := call(h, http.MethodPost, "/api/sync/pull", map[string]any{"id": id}); a.code != http.StatusOK {
		t.Errorf("pull after many of unknown chains: %d", a.code)
	}
}

// What a crash left of a half-written chain is deleted.
func TestLeftovers(t *testing.T) {
	dir := t.TempDir()
	left := filepath.Join(dir, ".push-123")
	if err := os.WriteFile(left, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	h, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(left); !os.IsNotExist(err) || h.Count() != 0 {
		t.Errorf("leftover: %v, count %d", err, h.Count())
	}
}
