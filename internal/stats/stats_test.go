package stats

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/puzzle"
)

// testBits is the puzzle's difficulty in the tests: solved in a moment.
const testBits = 6

// get asks h for a challenge, and returns it with its zero bits.
func get(t *testing.T, h *Handler) (token string, zeros int) {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/stats/challenge", nil))
	var answer struct {
		C    string `json:"c"`
		Bits int    `json:"bits"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("challenge: status %d, %q", w.Code, w.Body)
	}
	return answer.C, answer.Bits
}

// solve finds a nonce for a challenge, as static/pow.js does.
func solve(token string, zeros int) string { return puzzle.Solve(token, zeros) }

// report is a report of this version with every field's first value and no error but for
// changes (nil removes a field), with the puzzle of a new challenge from h solved.
func report(t *testing.T, h *Handler, changes map[string]any) string {
	t.Helper()
	token, zeros := get(t, h)
	r := map[string]any{"v": Version, "c": token, "n": solve(token, zeros), ErrorField: ""}
	for name, values := range Fields {
		r[name] = values[0]
	}
	for k, v := range changes {
		if v == nil {
			delete(r, k)
		} else {
			r[k] = v
		}
	}
	b, _ := json.Marshal(r)
	return string(b)
}

func newHandler(counted *[]map[string]string, now *time.Time) *Handler {
	return &Handler{
		Count: func(f map[string]string) { *counted = append(*counted, f) },
		now:   func() time.Time { return *now },
		Bits:  testBits,
	}
}

func post(t *testing.T, h *Handler, body, fetchSite string) int {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, "/api/stats", strings.NewReader(body))
	if fetchSite != "" {
		r.Header.Set("Sec-Fetch-Site", fetchSite)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control %q", w.Header().Get("Cache-Control"))
	}
	return w.Code
}

func TestHandler(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)

	if code := post(t, h, report(t, h, map[string]any{"diet": "vegan", "allergens": "yes"}), "same-origin"); code != http.StatusNoContent {
		t.Fatalf("valid report: status %d", code)
	}
	if len(counted) != 1 || counted[0]["diet"] != "vegan" || counted[0]["allergens"] != "yes" || len(counted[0]) != len(Fields)+1 {
		t.Errorf("counted %v", counted)
	}
	for name, body := range map[string]string{
		"not JSON":             "hello",
		"other version":        report(t, h, map[string]any{"v": 1}),
		"no version":           report(t, h, map[string]any{"v": nil}),
		"field missing":        report(t, h, map[string]any{"diet": nil}),
		"unknown field":        report(t, h, map[string]any{"user": "abc123"}),
		"unknown value":        report(t, h, map[string]any{"diet": "pescetarian"}),
		"allergen names":       report(t, h, map[string]any{"allergens": []string{"gluten"}}),
		"number for a string":  report(t, h, map[string]any{"app": 1}),
		"too large":            report(t, h, map[string]any{"pad": strings.Repeat("x", 2000)}),
		"an array, not object": "[1]",
		"no challenge":         report(t, h, map[string]any{"c": nil}),
		"no nonce":             report(t, h, map[string]any{"n": nil}),
		"made-up challenge":    report(t, h, map[string]any{"c": "AQAAAABpPU4ABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}),
		"nonce not hex":        report(t, h, map[string]any{"n": "zzzzzzzzzzzzzzzz"}),
		"a new field missing":  report(t, h, map[string]any{"weeks": nil}),
		"no error field":       report(t, h, map[string]any{ErrorField: nil}),
		"error not a string":   report(t, h, map[string]any{ErrorField: 3}),
		"error too long":       report(t, h, map[string]any{ErrorField: strings.Repeat("x", 41)}),
		"version 2, new field": report(t, h, map[string]any{"v": 2}),
		"version 3, new field": report(t, h, map[string]any{"v": 3}),
		"version 5":            report(t, h, map[string]any{"v": 5}),
	} {
		if code := post(t, h, body, ""); code < 400 {
			t.Errorf("%s: status %d, want an error", name, code)
		}
	}
	if code := post(t, h, report(t, h, nil), "cross-site"); code != http.StatusForbidden {
		t.Errorf("cross-site report: status %d", code)
	}
	if len(counted) != 1 {
		t.Errorf("invalid reports were counted: %d", len(counted))
	}
}

func TestPuzzle(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)
	body := func(token, nonce string) string {
		r := map[string]any{"v": Version, "c": token, "n": nonce, ErrorField: ""}
		for name, values := range Fields {
			r[name] = values[0]
		}
		b, _ := json.Marshal(r)
		return string(b)
	}

	// Unsolved: a nonce that doesn't give the zero bits.
	token, zeros := get(t, h)
	if zeros != testBits {
		t.Errorf("a challenge with %d zero bits, want %d", zeros, testBits)
	}
	nonce := solve(token, zeros)
	wrong := ""
	for i := uint64(0); wrong == ""; i++ {
		n := make([]byte, 8)
		binary.BigEndian.PutUint64(n, i)
		if !puzzle.Solves(token, n, zeros) {
			wrong = hex.EncodeToString(n)
		}
	}
	if code := post(t, h, body(token, wrong), ""); code != http.StatusForbidden {
		t.Errorf("unsolved: status %d", code)
	}
	// Solved, and counted once only: the same solution again is refused.
	if code := post(t, h, body(token, nonce), ""); code != http.StatusNoContent {
		t.Errorf("solved: status %d", code)
	}
	if code := post(t, h, body(token, nonce), ""); code != http.StatusForbidden {
		t.Errorf("the same challenge again: status %d", code)
	}
	// A challenge whose difficulty was changed: its signature no longer fits.
	token, zeros = get(t, h)
	raw, _ := base64Decode(token)
	raw[9] = 0
	if code := post(t, h, body(base64Encode(raw), solve(base64Encode(raw), 0)), ""); code != http.StatusForbidden {
		t.Errorf("easier challenge made up: status %d", code)
	}
	// Too old.
	nonce = solve(token, zeros)
	now = now.Add(puzzle.Life + time.Second)
	if code := post(t, h, body(token, nonce), ""); code != http.StatusForbidden {
		t.Errorf("too old: status %d", code)
	}
	// A new server (a restart): the challenges it handed out before don't count.
	token, zeros = get(t, h)
	other := newHandler(&counted, &now)
	if code := post(t, other, body(token, solve(token, zeros)), ""); code != http.StatusForbidden {
		t.Errorf("another server's challenge: status %d", code)
	}
	if len(counted) != 1 {
		t.Errorf("%d counted, want 1", len(counted))
	}
}

func TestDifficulty(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)
	usual := 20 // the busiest 10 minutes of the last days
	h.Normal = func() int { return usual }
	bits := func() int { _, zeros := get(t, h); return zeros }
	send := func(n int) {
		for range n {
			if code := post(t, h, report(t, h, nil), ""); code != http.StatusNoContent {
				t.Fatalf("report: status %d", code)
			}
		}
	}

	// Twice the usual (40) still is: as hard as always.
	send(40)
	if got := bits(); got != testBits {
		t.Errorf("at twice the usual pace: %d bits, want %d", got, testBits)
	}
	// One more bit for each doubling beyond.
	send(1)
	if got := bits(); got != testBits+1 {
		t.Errorf("beyond twice the usual: %d bits, want %d", got, testBits+1)
	}
	send(40)
	if got := bits(); got != testBits+2 {
		t.Errorf("at 81: %d bits, want %d", got, testBits+2)
	}
	// Never harder than MaxBits allows, however many come.
	now = now.Add(time.Second) // past the burst of the rate limit, a little at a time
	for range 30 {
		now = now.Add(time.Second)
		send(10)
	}
	if got := bits(); got != testBits+MaxBits-BaseBits {
		t.Errorf("at %d reports: %d bits, want the most, %d", len(counted), got, testBits+MaxBits-BaseBits)
	}
	// In the next ten minutes, the reports before count less and less (here a fifth of them,
	// 68: one bit more); twenty minutes later, not at all.
	now = now.Truncate(10 * time.Minute).Add(18 * time.Minute)
	if got := bits(); got != testBits+1 {
		t.Errorf("eight minutes into the next ten: %d bits, want %d", got, testBits+1)
	}
	now = now.Add(20 * time.Minute)
	if got := bits(); got != testBits {
		t.Errorf("twenty minutes later: %d bits, want %d", got, testBits)
	}
	// Without a usual pace (a young site), minNormal counts as usual.
	h.Normal = func() int { return 0 }
	send(minNormal)
	if got := bits(); got != testBits {
		t.Errorf("at minNormal: %d bits, want %d", got, testBits)
	}
}

func TestRateLimit(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)
	h.Normal = func() int { return 1000 } // the puzzle stays easy
	for range burst {
		post(t, h, report(t, h, nil), "")
	}
	if code := post(t, h, report(t, h, nil), ""); code != http.StatusTooManyRequests {
		t.Errorf("past the burst: status %d", code)
	}
	now = now.Add(time.Second)
	if code := post(t, h, report(t, h, nil), ""); code != http.StatusNoContent {
		t.Errorf("a second later: status %d", code)
	}
	if len(counted) != burst+1 {
		t.Errorf("%d counted, want %d", len(counted), burst+1)
	}
}

// Made-up reports, without a solved puzzle, don't take from the rate limit: however many come,
// the real ones are still counted.
func TestRateLimitOnlySolved(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)
	for range 3 * burst {
		post(t, h, `{"v":3}`, "")                                        // not a report
		post(t, h, report(t, h, map[string]any{"n": "not a nonce"}), "") // not solved
		post(t, h, report(t, h, map[string]any{"c": "forged"}), "")      // not a challenge of the server
	}
	if code := post(t, h, report(t, h, nil), ""); code != http.StatusNoContent {
		t.Errorf("a real report after made-up ones: status %d", code)
	}
	if len(counted) != 1 {
		t.Errorf("%d counted, want 1", len(counted))
	}
}

func base64Decode(s string) ([]byte, error) { return base64.RawURLEncoding.DecodeString(s) }
func base64Encode(b []byte) string          { return base64.RawURLEncoding.EncodeToString(b) }

// Pages saved before an update send reports of the version before: without the new fields, and
// counted. A report's error place counts if the site knows it, as "other" if not.
func TestVersions(t *testing.T) {
	var counted []map[string]string
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	h := newHandler(&counted, &now)
	h.Place = func(at string) bool { return at == "filter:12" }

	for version, newest := range map[int]string{2: "weeks", 3: "device"} {
		counted = nil
		old := map[string]any{"v": version}
		if version < 3 {
			old[ErrorField] = nil
		}
		for name, since := range Since {
			if since > version {
				old[name] = nil
			}
		}
		if code := post(t, h, report(t, h, old), ""); code != http.StatusNoContent {
			t.Fatalf("version %d: status %d", version, code)
		}
		if _, ok := counted[0][newest]; ok || len(counted[0]) != len(Fields)+2-len(old) {
			t.Errorf("version %d counted as %v", version, counted[0])
		}
	}
	for at, want := range map[string]string{"filter:12": "filter:12", "filter:13": "other", "": ""} {
		counted = nil
		if code := post(t, h, report(t, h, map[string]any{ErrorField: at, "errors": "1", "weeks": "3-5"}), ""); code != http.StatusNoContent {
			t.Fatalf("error at %q: status %d", at, code)
		}
		if got := counted[0][ErrorField]; got != want || counted[0]["weeks"] != "3-5" {
			t.Errorf("error at %q counted as %q, want %q (%v)", at, got, want, counted[0])
		}
	}
}
