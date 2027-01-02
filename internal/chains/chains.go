// Package chains keeps the sync chains: the settings a visitor's devices share (see sync.js).
//
// The server can't read what it keeps, and doesn't know whose it is. A chain is born on one
// device as a random secret, which its other devices get through a link or a QR code. From the
// secret the browser works out the chain's ID and the key it encrypts the settings with
// (AES-GCM); the server sees only the ID and the encrypted settings. The secret itself, in the
// link after #, never reaches the server. Nothing else is kept: not the devices, not who sent
// what, only the time of the last use, to the day, so that a chain no device has used for
// Unused is deleted.
//
// A device with the site in view asks to be told of changes (POST /api/sync/wait): the answer
// waits until another device changes the chain, so a change shows on the others at once without
// any of them asking again and again. Each device waiting takes one open connection and no work.
// So that this can't be used against the server, only MaxWaiting devices wait at a time, and
// MaxWaitingPerChain of one chain; a device refused asks again now and then instead. And one
// chain can only be read and changed so often (see share), so no chain takes what all share.
//
// Anyone who knows a chain's ID can read its encrypted settings, or overwrite them; the ID is
// a random 128-bit number known only to the chain's devices. Setting up a chain costs a puzzle
// (see package puzzle), and there are at most MaxChains, so the disk can't be filled.
package chains

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"mensaplan/internal/puzzle"
)

const (
	// Unused is how long a chain is kept that no device opened the site with: about three months.
	Unused = 92 * 24 * time.Hour
	// MaxChains is the most chains kept. Beyond, new ones are refused until old ones expire.
	MaxChains = 20000
	// MaxData is the most a chain's encrypted settings may take, base64-encoded; settings with
	// a hundred starred dishes take about 2 to 3 KB (compressed, see sync.js).
	MaxData = 12 << 10
	maxBody = MaxData + 1<<10

	// WaitFor is how long a device waits for a change before it is told that there is none, and
	// asks again: less than the server's WriteTimeout (see main.go) and than Cloudflare's 100 s.
	WaitFor = 50 * time.Second
	// MaxWaiting is the most devices that wait at a time. Each takes a connection of the server
	// and up to two of Caddy; the server may have 16384 (see docker-compose.yml).
	MaxWaiting = 500
	// MaxWaitingPerChain is the most devices of one chain that wait at a time.
	MaxWaitingPerChain = 10
)

var idPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// Handler serves GET /api/sync/challenge (the puzzle a new chain costs), POST /api/sync/pull,
// POST /api/sync/push and POST /api/sync/wait. Open makes one.
type Handler struct {
	Dir string
	Log *slog.Logger
	// Bits, if set, is the puzzle's zero bits instead of puzzle.BaseBits: easier ones for tests.
	Bits int
	// Opened, if set, is told of each chain a device opens, the first time each day, and
	// whether it was just created (monitor.CountSyncOpened): which chain isn't said.
	Opened func(created bool)

	now     func() time.Time
	puzzles puzzle.Puzzles
	mu      sync.Mutex
	count   int // chains kept
	creates bucket
	uses    bucket
	waits   bucket
	shares  map[string]*share // by chain: how often it may still be read and changed
	waiting int               // devices waiting
	lines   map[string]*line  // by chain: its devices waiting
	closing chan struct{}     // closed when the server stops

	waitFor time.Duration // WaitFor, but in tests
}

// line is the devices of a chain that wait for its next change.
type line struct {
	changed chan struct{} // closed when it changes
	devices int
}

// Open keeps the chains in dir, creating it if needed, and deletes those unused for Unused.
func Open(dir string, log *slog.Logger) (*Handler, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	h := &Handler{Dir: dir, Log: log}
	h.init()
	return h, h.expire()
}

func (h *Handler) init() {
	// A burst, then a steady pace, for all visitors together.
	h.creates = bucket{burst: 30, perSecond: 0.2}
	h.uses = bucket{burst: 300, perSecond: 30}
	h.waits = bucket{burst: 300, perSecond: 30}
	h.shares = map[string]*share{}
	h.lines = map[string]*line{}
	h.closing = make(chan struct{})
	h.waitFor = WaitFor
}

// share is how often one chain may be changed, and read or waited for, each: a visitor going
// through the settings on a few devices stays well below.
type share struct{ changes, reads bucket }

// share returns what the chain with id may still do. h.mu must be held, and the chain exist, so that
// there are no more of these than chains.
func (h *Handler) share(id string) *share {
	s := h.shares[id]
	if s == nil {
		s = &share{changes: bucket{burst: 30, perSecond: 0.5}, reads: bucket{burst: 120, perSecond: 2}}
		h.shares[id] = s
	}
	return s
}

func (h *Handler) time() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

// Run deletes the chains unused for Unused once a day, until ctx is cancelled. Then it sends the
// devices waiting away, so that the server can stop.
func (h *Handler) Run(ctx context.Context) {
	tick := time.NewTicker(24 * time.Hour)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			close(h.closing)
			return
		case <-tick.C:
			if err := h.expire(); err != nil && h.Log != nil {
				h.Log.Error("deleting unused sync chains", "err", err)
			}
		}
	}
}

// Count is how many chains there are.
func (h *Handler) Count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.count
}

// tmpPrefix starts the name of a chain's file while it is written, see write.
const tmpPrefix = ".push-"

// expire deletes the chains last used more than Unused ago, and what a crash left of files being
// written, and counts the other chains.
func (h *Handler) expire() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	entries, err := os.ReadDir(h.Dir)
	if err != nil {
		return err
	}
	cutoff := h.time().Add(-Unused)
	count := 0
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), tmpPrefix) { // none is being written now, as h.mu is held
			_ = os.Remove(filepath.Join(h.Dir, e.Name()))
			continue
		}
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !idPattern.MatchString(id) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			if err := os.Remove(filepath.Join(h.Dir, e.Name())); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			continue
		}
		count++
	}
	h.count = count
	for id, s := range h.shares {
		if h.time().Sub(s.changes.last) > time.Hour && h.time().Sub(s.reads.last) > time.Hour {
			delete(h.shares, id) // full again
		}
	}
	return nil
}

// stored is a chain on disk.
type stored struct {
	Rev  int    `json:"rev"`  // counts the changes; a push names the one it changes
	Data string `json:"data"` // the encrypted settings, base64url
}

// request is what the page sends.
type request struct {
	ID   string `json:"id"`
	Rev  int    `json:"rev"`            // push: the version changed; 0 sets up a new chain
	Data string `json:"data,omitempty"` // push
	C    string `json:"c,omitempty"`    // push of a new chain: the puzzle and its solution
	N    string `json:"n,omitempty"`
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Only the site's own pages sync.
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		http.Error(w, "only from the site itself", http.StatusForbidden)
		return
	}
	now := h.time()
	if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/challenge") {
		bits := puzzle.BaseBits
		if h.Bits > 0 {
			bits = h.Bits
		}
		writeJSON(w, http.StatusOK, map[string]any{"c": h.puzzles.New(now, bits), "bits": bits})
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	var req request
	if err != nil || len(raw) > maxBody || json.Unmarshal(raw, &req) != nil || !idPattern.MatchString(req.ID) {
		http.Error(w, "not a sync request", http.StatusBadRequest)
		return
	}
	switch {
	case strings.HasSuffix(r.URL.Path, "/pull"):
		h.pull(w, req, now)
	case strings.HasSuffix(r.URL.Path, "/push"):
		h.push(w, req, now)
	case strings.HasSuffix(r.URL.Path, "/wait"):
		h.wait(w, r, req, now)
	default:
		http.NotFound(w, r)
	}
}

func (h *Handler) pull(w http.ResponseWriter, req request, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	// Read before the limit is checked: asking for chains that don't exist takes nothing from
	// what all chains share.
	c, err := h.read(req.ID)
	if err != nil {
		h.fail(w, err)
		return
	}
	if !h.share(req.ID).reads.allow(now) || !h.uses.allow(now) { // its own share first, as in push
		http.Error(w, "too many requests, try again later", http.StatusTooManyRequests)
		return
	}
	if h.firstToday(req.ID, now) {
		h.mark(req.ID, now)
		h.opened(false)
	}
	writeJSON(w, http.StatusOK, c)
}

// wait answers with the chain once it is another version than the one the device has (req.Rev):
// at once if it is already, else when another device changes it, or with 204 if none does within
// WaitFor.
func (h *Handler) wait(w http.ResponseWriter, r *http.Request, req request, now time.Time) {
	c, l, ok := h.lineUp(w, req, now)
	if !ok {
		return
	}
	if l != nil {
		defer h.leave(req.ID, l)
		timer := time.NewTimer(h.waitFor)
		defer timer.Stop()
		select {
		case <-l.changed:
		case <-timer.C:
			w.WriteHeader(http.StatusNoContent)
			return
		case <-h.closing:
			http.Error(w, "the server restarts, try again later", http.StatusTooManyRequests)
			return
		case <-r.Context().Done():
			return // the device has gone
		}
		h.mu.Lock()
		var err error
		c, err = h.read(req.ID)
		h.mu.Unlock()
		if err != nil {
			h.fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, c)
}

// lineUp puts a device in its chain's line, to wait for the next change. Without a line, the
// chain is another version than the device has already, and returned. When not ok, the request is
// answered: there is no such chain, or too many are waiting.
func (h *Handler) lineUp(w http.ResponseWriter, req request, now time.Time) (c stored, l *line, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c, err := h.read(req.ID) // before the limit, as in pull
	if err != nil {
		h.fail(w, err)
		return c, nil, false
	}
	if !h.share(req.ID).reads.allow(now) || !h.waits.allow(now) {
		http.Error(w, "too many requests, try again later", http.StatusTooManyRequests)
		return c, nil, false
	}
	if h.firstToday(req.ID, now) { // the site left open overnight
		h.mark(req.ID, now)
		h.opened(false)
	}
	if c.Rev != req.Rev {
		return c, nil, true
	}
	l = h.lines[req.ID]
	if h.waiting >= MaxWaiting || l != nil && l.devices >= MaxWaitingPerChain {
		http.Error(w, "too many devices are waiting, try again later", http.StatusTooManyRequests)
		return c, nil, false
	}
	if l == nil {
		l = &line{changed: make(chan struct{})}
		h.lines[req.ID] = l
	}
	l.devices++
	h.waiting++
	return c, l, true
}

// leave takes a device out of a line it waited in.
func (h *Handler) leave(id string, l *line) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.waiting--
	l.devices--
	if l.devices == 0 && h.lines[id] == l {
		delete(h.lines, id)
	}
}

// tell wakes the devices waiting for a change of the chain with id. h.mu must be held.
func (h *Handler) tell(id string) {
	if l := h.lines[id]; l != nil {
		close(l.changed)
		delete(h.lines, id) // those who ask from now on wait for the next change
	}
}

func (h *Handler) push(w http.ResponseWriter, req request, now time.Time) {
	data, err := base64.RawURLEncoding.DecodeString(req.Data)
	if err != nil || len(data) < 12+16 || len(req.Data) > MaxData || req.Rev < 0 {
		http.Error(w, "not encrypted settings", http.StatusBadRequest)
		return
	}
	if req.Rev == 0 {
		// A new chain: costs a puzzle, checked before taking the lock, as it takes a moment.
		if err := h.puzzles.Check(req.C, req.N, now); err != nil {
			http.Error(w, err.Error(), http.StatusForbidden)
			return
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c, err := h.read(req.ID) // before the limits, as in pull
	missing := errors.Is(err, fs.ErrNotExist) && req.Rev == 0
	if err != nil && !missing {
		h.fail(w, err)
		return
	}
	// One chain changed over and over is refused before it takes from what all chains share.
	if !missing && !h.share(req.ID).changes.allow(now) {
		http.Error(w, "too many changes, try again later", http.StatusTooManyRequests)
		return
	}
	limit := &h.uses
	if req.Rev == 0 {
		limit = &h.creates
	}
	if !limit.allow(now) {
		http.Error(w, "too many requests, try again later", http.StatusTooManyRequests)
		return
	}
	if missing && h.count >= MaxChains {
		http.Error(w, "no room for new sync chains, try again later", http.StatusServiceUnavailable)
		return
	}
	if c.Rev != req.Rev {
		// Changed by another device meanwhile (or set up by one): the page merges and tries again.
		writeJSON(w, http.StatusConflict, c)
		return
	}
	next := stored{Rev: c.Rev + 1, Data: req.Data}
	first := req.Rev == 0 || h.firstToday(req.ID, now)
	if err := h.write(req.ID, next); err != nil {
		h.fail(w, err)
		return
	}
	h.mark(req.ID, now) // only the day, not the time of the change
	h.tell(req.ID)
	if first {
		h.opened(req.Rev == 0)
	}
	if req.Rev == 0 {
		h.count++
	}
	writeJSON(w, http.StatusOK, map[string]int{"rev": next.Rev})
}

func (h *Handler) fail(w http.ResponseWriter, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		http.Error(w, "no such sync chain", http.StatusNotFound)
		return
	}
	if h.Log != nil {
		h.Log.Error("sync chain", "err", err)
	}
	http.Error(w, "could not sync", http.StatusInternalServerError)
}

var errID = errors.New("not a sync chain ID")

// path is the file of the chain with id. ServeHTTP has checked the ID already; it is checked
// again right here, by every file access, so no other path can ever be made of it.
func (h *Handler) path(id string) (string, error) {
	if !idPattern.MatchString(id) {
		return "", errID
	}
	return filepath.Join(h.Dir, id+".json"), nil
}

func (h *Handler) read(id string) (stored, error) {
	var c stored
	path, err := h.path(id)
	if err != nil {
		return c, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	return c, json.Unmarshal(raw, &c)
}

// write saves a chain in full or not at all, also when the power fails: a new file, synced and
// renamed over the old one.
func (h *Handler) write(id string, c stored) error {
	path, err := h.path(id)
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(c)
	tmp, err := os.CreateTemp(h.Dir, tmpPrefix+"*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // after the rename, there is nothing left to remove
	_, err = tmp.Write(raw)
	if err == nil {
		err = tmp.Sync()
	}
	if err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// A chain's file time is its last use, to the day (in UTC): firstToday reports whether it
// wasn't used yet today, mark notes that it was.
func (h *Handler) firstToday(id string, now time.Time) bool {
	path, err := h.path(id)
	if err != nil {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.ModTime().Before(now.UTC().Truncate(24*time.Hour))
}

func (h *Handler) mark(id string, now time.Time) {
	day := now.UTC().Truncate(24 * time.Hour)
	if path, err := h.path(id); err == nil {
		_ = os.Chtimes(path, day, day)
	}
}

func (h *Handler) opened(created bool) {
	if h.Opened != nil {
		h.Opened(created)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// bucket is a token bucket: burst requests at once, then perSecond.
type bucket struct {
	burst, perSecond float64
	tokens           float64
	last             time.Time
}

func (b *bucket) allow(now time.Time) bool {
	if b.last.IsZero() {
		b.tokens = b.burst
	} else {
		b.tokens = min(b.burst, b.tokens+now.Sub(b.last).Seconds()*b.perSecond)
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
