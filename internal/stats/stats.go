// Package stats receives the anonymous usage reports the page sends, once a day per browser
// unless the visitor turned them off (see sendStats in app.js), and counts them.
//
// A report says only which features are on, never their contents: whether allergens are
// hidden, not which ones; how many dishes are starred (in ranges), not which. Since version 3
// it also says how often a few things were done since the browser's last report (in ranges:
// weeks opened, dishes shared, ...), and where in the site's own script an error happened, if
// one did: the part of app.js and the line, never the error's message, which could hold text
// of the page. Since version 4 it says whether the browser is on a phone or a computer, and
// whether dishes are sorted by goals. It carries no identifier, and nothing about the request
// (address, headers) is kept but the 10 minutes it arrived in. Each field, and that time, is
// counted on its own into the day's totals (monitor.CountUsage), never in combination with the
// others, so no one's set of answers can be pieced together again.
//
// Each report brings the solution of a puzzle the server set (see puzzle.go), which makes
// sending many made-up ones cost computing time.
package stats

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"sync"
	"time"

	"mensaplan/internal/puzzle"
)

// Version is the newest report format this code reads ("v"). Version 2 added the puzzle ("c"
// and "n"), versions 3 and 4 the fields of Since, and version 3 the error's place. Reports of
// versions 2 and 3 still count: pages saved before an update send them until they are reloaded.
const Version = 4

// Fields lists every field of a report with the values it may have. A report must have
// exactly the fields of its version (see Since), and, from version 3 on, "error".
var Fields = map[string][]string{
	"app":          yesNo,                            // opened from the home screen
	"lang":         {"en", "de"},                     // the page's language
	"theme":        {"system", "light", "dark"},      // the theme setting
	"price":        {"student", "staff", "external"}, // the price group
	"diet":         {"all", "vegetarian", "vegan"},   // the diet filter
	"allergens":    yesNo,                            // hides dishes with some allergens
	"campuses":     yesNo,                            // shows only some campuses
	"favourites":   amount,                           // how many canteens are starred
	"stars":        amount,                           // how many dishes are starred
	"near":         yesNo,                            // nearest first
	"open":         yesNo,                            // open now only
	"budget":       yesNo,                            // has a budget limit
	"search":       yesNo,                            // the search bar is open
	"openAll":      yesNo,                            // expanded dishes
	"noFooter":     yesNo,                            // footer removed
	"informatiker": yesNo,                            // the hidden Informatiker mode is on
	// Since version 3.
	"protein":       yesNo,  // protein per franc shown
	"hideNutrition": yesNo,  // nutrition values hidden
	"news":          yesNo,  // told about new features after an update (on unless turned off)
	"weeks":         amount, // canteens' weeks opened, since the last report
	"shares":        amount, // dishes shared
	"sharedOpens":   amount, // shared dishes opened, from a link
	"upcomingOpens": amount, // dishes of the coming days opened from the search
	"starsAdded":    amount, // dishes starred
	"offline":       amount, // page views that went offline
	"errors":        amount, // script errors
	// Since version 4.
	"device": {"phone", "computer"}, // by the screen's shape; tablets count as computers
	"goals":  yesNo,                 // dishes sorted by what matters to the visitor, never by what
}

// Since is the report version that added a field; the others are in every version.
var Since = map[string]int{
	"protein": 3, "hideNutrition": 3, "news": 3, "weeks": 3, "shares": 3, "sharedOpens": 3,
	"upcomingOpens": 3, "starsAdded": 3, "offline": 3, "errors": 3,
	"device": 4, "goals": 4,
}

// ErrorField is the field, from version 3 on, of where the last script error since the
// browser's last report happened: "" for none, else "<part>:<line>", a part of app.js and the
// line in it (see web.ErrorPlace). A place the server doesn't know (a part of another version,
// say) counts as "other".
const ErrorField = "error"

var (
	yesNo = []string{"yes", "no"}
	// amount is a count in ranges, so that a rare exact number can't stand for one person.
	amount = []string{"0", "1", "2", "3-5", "6-10", "11+"}
)

const (
	maxBody = 1 << 10 // a report is about 600 bytes
	// The rate limit, for all reports together: a burst of burst, then perSecond. Real
	// reports come once a day per browser, and each costs a puzzle; this caps how many are
	// counted. Only reports with a solved puzzle take from it, so made-up ones, which cost
	// nothing to send, can't use it up and keep the real ones from being counted.
	burst     = 100
	perSecond = 10.0
)

// Handler serves GET /api/stats/challenge, a puzzle to solve, and POST /api/stats, the report
// with its solution.
type Handler struct {
	Count func(fields map[string]string) // counts a valid report (monitor.CountUsage)
	// Place, if set, says whether an error's place is one in the site's script (see
	// ErrorField). Without it every place counts as "other".
	Place func(string) bool
	// Normal, if set, is the most reports there have been in 10 minutes on the last days, for
	// the puzzle's difficulty (monitor.BusiestUsage).
	Normal func() int

	// Bits, if set, is the zero bits of the usual puzzle instead of BaseBits: easier ones for
	// the tests, which can't wait long for a report.
	Bits int

	now    func() time.Time
	mu     sync.Mutex
	tokens float64
	last   time.Time
	// The puzzle, see puzzle.go.
	puzzles                puzzle.Puzzles
	slot                   time.Time // the 10 minutes reports are counted in now
	counted, countedBefore int       // reports counted in them, and in the 10 minutes before
}

func (h *Handler) time() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Only the site's own pages send reports. Browsers say where a request comes from;
	// anything else can send it anyway, which the puzzle and the rate limit make costly.
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		http.Error(w, "reports only from the site itself", http.StatusForbidden)
		return
	}
	if r.Method == http.MethodGet {
		token, zeros := h.challenge(h.time())
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"c": token, "bits": zeros})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil || len(raw) > maxBody {
		http.Error(w, "report too large", http.StatusRequestEntityTooLarge)
		return
	}
	fields, token, nonce, ok := parse(raw, h.Place)
	if !ok {
		http.Error(w, "not a valid report", http.StatusBadRequest)
		return
	}
	now := h.time()
	if err := h.puzzles.Check(token, nonce, now); err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	if !h.allow() {
		http.Error(w, "too many reports", http.StatusTooManyRequests)
		return
	}
	h.mu.Lock()
	h.rotate(now)
	h.counted++
	h.mu.Unlock()
	h.Count(fields)
	w.WriteHeader(http.StatusNoContent)
}

// parse checks a report and returns its fields, and its puzzle's challenge and nonce, or false
// if it isn't exactly a report of versions 2 to 4. place says whether an error's place is known.
func parse(raw []byte, place func(string) bool) (fields map[string]string, token, nonce string, ok bool) {
	var report map[string]json.RawMessage
	if json.Unmarshal(raw, &report) != nil {
		return nil, "", "", false
	}
	var v int
	if json.Unmarshal(report["v"], &v) != nil || v < 2 || v > Version {
		return nil, "", "", false
	}
	expected := 3 // v, c and n
	if v >= 3 {
		expected++ // the error's place
	}
	for name := range Fields {
		if Since[name] <= v {
			expected++
		}
	}
	if len(report) != expected || json.Unmarshal(report["c"], &token) != nil || json.Unmarshal(report["n"], &nonce) != nil {
		return nil, "", "", false
	}
	fields = make(map[string]string, expected)
	if v >= 3 {
		var at string
		if json.Unmarshal(report[ErrorField], &at) != nil || len(at) > 40 {
			return nil, "", "", false
		}
		if at != "" && (place == nil || !place(at)) {
			at = "other"
		}
		fields[ErrorField] = at
	}
	for name, allowed := range Fields {
		if Since[name] > v {
			continue
		}
		var value string
		if json.Unmarshal(report[name], &value) != nil || !slices.Contains(allowed, value) {
			return nil, "", "", false
		}
		fields[name] = value
	}
	return fields, token, nonce, true
}

// allow takes a token from the rate limit's bucket, if there is one.
func (h *Handler) allow() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.time()
	if h.last.IsZero() {
		h.tokens = burst
	} else {
		h.tokens = min(burst, h.tokens+now.Sub(h.last).Seconds()*perSecond)
	}
	h.last = now
	if h.tokens < 1 {
		return false
	}
	h.tokens--
	return true
}
