package backup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
)

// memory is a storage for tests.
type memory struct {
	mu     sync.Mutex
	files  map[string][]byte
	locked bool  // files can't be deleted or overwritten
	err    error // what every request fails with
}

func (m *memory) Put(_ context.Context, name string, data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.locked && m.files[name] != nil {
		return errRefused
	}
	if m.err == nil {
		m.files[name] = bytes.Clone(data)
	}
	return m.err
}

func (m *memory) Get(_ context.Context, name string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.files[name] == nil {
		return nil, errors.New("404")
	}
	return bytes.Clone(m.files[name]), m.err
}

func (m *memory) List(_ context.Context, prefix string) (out []object, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for name, data := range m.files {
		if strings.HasPrefix(name, prefix) {
			out = append(out, object{name, int64(len(data))})
		}
	}
	return out, m.err
}

func (m *memory) Delete(_ context.Context, name string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.locked && m.files[name] != nil {
		return errRefused
	}
	delete(m.files, name)
	return m.err
}

var (
	zurich, _ = time.LoadLocation("Europe/Zurich")
	key       = bytes.Repeat([]byte{7}, 32)
	quiet     = slog.New(slog.DiscardHandler)
)

func chainFile(n int) string { return fmt.Sprintf("sync/%032x.json", n) }

// fill makes a data directory as the server leaves it: two archived days, menus, statistics, two
// chains and an allergen name; and photos and logs, which aren't backed up.
func fill(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	day := func(dish string) map[string]menu.Day {
		return map[string]menu.Day{"polyterrasse": {Lunch: menu.Meal{Dishes: []menu.Dish{{Name: menu.Same(dish)}}}}}
	}
	past := &archive.Archive{Dir: filepath.Join(dir, "archive")}
	if err := past.Save(map[string]map[string]menu.Day{"2026-12-01": day("Soup"), "2026-12-02": day("Curry")}); err != nil {
		t.Fatal(err)
	}
	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err != nil {
		t.Fatal(err)
	}
	store.Replace("polyterrasse", "2026-12-14", "2026-12-14", map[string]menu.Day{"2026-12-14": day("Rösti")["polyterrasse"]})
	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), zurich)
	if err != nil {
		t.Fatal(err)
	}
	mon.CountUsage(map[string]string{"lang": "de"})
	names, err := menu.OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := names.Note("Hühnerei", "ETH", "polyterrasse", "Omelette", time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(store.Save(), mon.Save(), names.Decide("hühnerei", "eggs", menu.Text{})); err != nil {
		t.Fatal(err)
	}
	for file, text := range map[string]string{chainFile(1): `{"rev":3,"data":"abc"}`, chainFile(2): `{"rev":1,"data":"def"}`, "sync/.push-1": "x", "photos/aa.jpg": "x", "logs/2026-12-14.jsonl": "{}"} {
		put(t, dir, file, text)
	}
	used := time.Now().Add(-48 * time.Hour).Truncate(time.Second)
	if err := os.Chtimes(filepath.Join(dir, chainFile(1)), used, used); err != nil {
		t.Fatal(err)
	}
	return dir
}

func put(t *testing.T, dir, file, text string) {
	t.Helper()
	path := filepath.Join(dir, file)
	if err := errors.Join(os.MkdirAll(filepath.Dir(path), 0o700), os.WriteFile(path, []byte(text), 0o600)); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, dir, file string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, file))
	if err != nil {
		t.Error(err)
	}
	return string(raw)
}

// A backup brings everything back on a new, empty server.
func TestRestoreOnNewServer(t *testing.T) {
	dir := fill(t)
	storage := &memory{files: map[string][]byte{}, locked: true}
	s := &Service{Dir: dir, Storage: storage, Key: key, Zone: zurich, Log: quiet}
	s.nightly(t.Context())
	state := s.State()
	if len(state.Backups) != 1 || state.Problem != "" || state.Locked != LockOn || state.Doing != "" || state.Last.Err != "" {
		t.Fatalf("after the first backup: %+v, last %+v", state, state.Last)
	}
	if want := (Contents{Days: 2, First: "2026-12-01", Last: "2026-12-02", Chains: 2, Statistics: 1, Allergens: 1, Menus: 1}); state.Last.Contents != want {
		t.Errorf("it holds %+v, want %+v", state.Last.Contents, want)
	}
	name := state.Backups[0].Name
	if raw := storage.files[name]; bytes.Contains(raw, []byte("polyterrasse")) || bytes.Contains(raw, []byte("archive")) {
		t.Error("not encrypted")
	}

	fresh := t.TempDir()
	restarted := make(chan struct{})
	n := &Service{Dir: fresh, Storage: storage, Key: key, Zone: zurich, Log: quiet, Restart: func() { close(restarted) }}
	if err := n.list(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := n.Start(Restore, "mensaplan-20200101T000000Z.backup"); !errors.Is(err, ErrNoBackup) {
		t.Errorf("a backup that isn't there: %v", err)
	}
	if err := n.Start(Restore, name); err != nil {
		t.Fatal(err)
	}
	<-restarted
	if err := n.Start(Make, ""); !errors.Is(err, ErrBusy) {
		t.Errorf("while the server restarts: %v", err)
	}
	if count, err := Apply(fresh, zurich); count != 7 || err != nil {
		t.Errorf("put back %d files, %v, want 7", count, err)
	}
	for _, file := range []string{"menus.json", "monitor.json", "allergens.json", "archive/2026-12-01.json.gz", "archive/2026-12-02.json.gz", chainFile(1), chainFile(2)} {
		if read(t, fresh, file) != read(t, dir, file) {
			t.Errorf("%s isn't as it was", file)
		}
	}
	was, _ := os.Stat(filepath.Join(dir, chainFile(1)))
	if is, err := os.Stat(filepath.Join(fresh, chainFile(1))); err != nil || !is.ModTime().Equal(was.ModTime()) {
		t.Error("a chain's last use is lost")
	}
	entries, _ := os.ReadDir(fresh)
	if len(entries) != 5 {
		t.Errorf("left in the data directory: %v", entries)
	}
	if count, err := Apply(fresh, zurich); count != 0 || err != nil {
		t.Errorf("the next start: %d, %v", count, err)
	}
}

// On a running server, what was added or changed since stays, what is damaged comes back, and what
// is replaced can still be found.
func TestRestoreKeepsNewer(t *testing.T) {
	dir := fill(t)
	sealed, err := pack(dir, "n", key)
	if err != nil {
		t.Fatal(err)
	}
	statistics := read(t, dir, "monitor.json")
	put(t, dir, chainFile(1), `{"rev":4,"data":"newer"}`)
	put(t, dir, chainFile(3), `{"rev":1,"data":"new"}`)
	put(t, dir, "archive/2026-12-01.json.gz", "cut sh")
	put(t, dir, "monitor.json", `{"version":1}`)
	if err := os.Remove(filepath.Join(dir, chainFile(2))); err != nil {
		t.Fatal(err)
	}
	if _, err := prepare(dir, sealed, "n", key, zurich); err != nil {
		t.Fatal(err)
	}
	// The running server still writes until it stops; and the first start stops halfway.
	put(t, dir, "monitor.json", `{"version":2}`)
	stop := filepath.Join(dir, replaced, "monitor.json")
	if err := os.MkdirAll(filepath.Join(stop, "x"), 0o700); err != nil { // the file can't be moved there
		t.Fatal(err)
	}
	if _, err := Apply(dir, zurich); err == nil {
		t.Fatal("no failure")
	}
	if err := os.RemoveAll(stop); err != nil {
		t.Fatal(err)
	}
	if _, err := Apply(dir, zurich); err != nil {
		t.Fatal(err)
	}
	for file, want := range map[string]string{
		chainFile(1): `{"rev":4,"data":"newer"}`, chainFile(2): `{"rev":1,"data":"def"}`, chainFile(3): `{"rev":1,"data":"new"}`,
		"monitor.json": statistics, replaced + "/monitor.json": `{"version":2}`, replaced + "/archive/2026-12-01.json.gz": "cut sh", "photos/aa.jpg": "x",
	} {
		if got := read(t, dir, file); got != want {
			t.Errorf("%s: %.40q, want %.40q", file, got, want)
		}
	}
	if !readable(filepath.Join(dir, "archive/2026-12-01.json.gz")) {
		t.Error("the damaged day didn't come back")
	}
}

// On a server that has menus again, those of the days that are over and that it doesn't have come back.
func TestRestorePastMenus(t *testing.T) {
	dir := fill(t) // its menus.json has 2026-12-14
	past := filepath.Join(dir, "menus.json")
	store, err := menu.Open(past)
	if err != nil {
		t.Fatal(err)
	}
	day := store.On("2026-12-14")["polyterrasse"]
	for _, date := range []string{"2026-12-02", "2026-12-15", "2999-01-01"} { // archived, in the live menus, to come
		store.Replace("polyterrasse", date, date, map[string]menu.Day{date: day})
	}
	if err := store.Save(); err != nil {
		t.Fatal(err)
	}
	sealed, err := pack(dir, "n", key)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(past); err != nil {
		t.Fatal(err)
	}
	live, err := menu.Open(past)
	if err != nil {
		t.Fatal(err)
	}
	live.Replace("uzh-mercato", "2026-12-15", "2026-12-15", map[string]menu.Day{"2026-12-15": day})
	if err := live.Save(); err != nil {
		t.Fatal(err)
	}
	if _, err := prepare(dir, sealed, "n", key, zurich); err != nil {
		t.Fatal(err)
	}
	if _, err := Apply(dir, zurich); err != nil {
		t.Fatal(err)
	}
	after, err := menu.Open(past)
	if err != nil {
		t.Fatal(err)
	}
	if got := after.Dates(); !slices.Equal(got, []string{"2026-12-14", "2026-12-15"}) || len(after.On("2026-12-15")) != 1 {
		t.Errorf("menus of %v, and %d canteens on the day that the server had", got, len(after.On("2026-12-15")))
	}
}

// What was changed, cut short, renamed, made with another key or holds other files isn't restored,
// and nothing is left of it.
func TestBadBackups(t *testing.T) {
	dir := fill(t)
	good, err := pack(dir, "n", key)
	if err != nil {
		t.Fatal(err)
	}
	flipped := bytes.Clone(good)
	flipped[len(flipped)/2] ^= 1
	put(t, dir, "archive/2026-12-02.json.gz", "not gzip")
	damaged, _ := pack(dir, "n", key)
	for what, c := range map[string]struct {
		sealed []byte
		name   string
		key    []byte
	}{
		"changed":      {flipped, "n", key},
		"cut short":    {good[:len(good)-9], "n", key},
		"empty":        {nil, "n", key},
		"renamed":      {good, "m", key},
		"another key":  {good, "n", bytes.Repeat([]byte{8}, 32)},
		"damaged file": {damaged, "n", key},
		"evil":         {evil(t, "../../etc/passwd"), "n", key},
		"evil chain":   {evil(t, "sync/../../x.json"), "n", key},
	} {
		if _, err := prepare(dir, c.sealed, c.name, c.key, zurich); err == nil {
			t.Errorf("%s: no error", what)
		}
		for _, left := range []string{checking, prepared} {
			if _, err := os.Stat(filepath.Join(dir, left)); err == nil {
				t.Errorf("%s: %s is left", what, left)
			}
		}
	}
	for _, text := range []string{"", "abc", strings.Repeat("z", 64), strings.Repeat("ab", 31)} {
		if _, err := ParseKey(text); err == nil {
			t.Errorf("key %q taken", text)
		}
	}
}

// Old backups go, but never the newest few; one is made each night, and a failure is a problem until
// the next that works.
func TestNightly(t *testing.T) {
	now := time.Date(2027, 1, 10, 2, 0, 0, 0, zurich)
	storage := &memory{files: map[string][]byte{"mensaplan-notes.txt": {1}, "other.backup": {1}}}
	for d := 1; d <= 40; d++ {
		storage.files[now.Add(91*time.Minute).AddDate(0, 0, -d).UTC().Format(nameForm)] = []byte("x")
	}
	s := &Service{Dir: fill(t), Storage: storage, Key: key, Zone: zurich, Log: quiet, now: func() time.Time { return now }}
	backups := func() int { return len(s.State().Backups) }
	s.nightly(t.Context())
	if backups() != 40 {
		t.Fatalf("%d backups at 2:00, want none made yet", backups())
	}
	now = time.Date(2027, 1, 10, 3, 31, 0, 0, zurich)
	s.nightly(t.Context())
	s.nightly(t.Context()) // not twice
	if p := s.State().Problem; !strings.Contains(p, "aren't locked") {
		t.Errorf("without a lock: problem %q", p)
	}
	if got := backups(); got != 32 || s.State().Backups[0].At.In(zurich) != now {
		t.Errorf("%d backups at 3:31, want the new one and 31 older ones", got)
	}
	if len(storage.files) != 34 {
		t.Errorf("%d files, want the other two too", len(storage.files))
	}

	// Locked, the old ones stay, which is no problem; and the lock is seen each time.
	storage.locked = true
	for range 2 {
		now = now.AddDate(0, 0, 1)
		s.nightly(t.Context())
		if state := s.State(); state.Locked != LockOn || state.Problem != "" {
			t.Errorf("with a lock: %v, problem %q", state.Locked, state.Problem)
		}
	}
	if got := backups(); got != 34 {
		t.Errorf("%d backups with a lock, want none deleted", got)
	}
	storage.err = errors.New("no such bucket")
	now = now.AddDate(0, 0, 1)
	s.nightly(t.Context())
	if p := s.State().Problem; !strings.Contains(p, "no such bucket") {
		t.Errorf("problem: %q", p)
	}
	storage.err = nil
	now = now.Add(30 * time.Minute)
	s.nightly(t.Context())
	if s.State().Problem == "" {
		t.Error("tried again after half an hour")
	}
	now = now.Add(31 * time.Minute)
	s.nightly(t.Context())
	if p := s.State().Problem; p != "" {
		t.Errorf("an hour later: %s", p)
	}

	storage.locked = false

	// Made by nobody for a while: a problem; and then the newest 7 stay, however old.
	now = now.AddDate(0, 0, 3)
	if p := s.State().Problem; p == "" {
		t.Error("no problem after three days without a backup")
	}
	now = now.AddDate(1, 0, 0)
	s.nightly(t.Context())
	if got := backups(); got != keepAlways {
		t.Errorf("%d backups a year later, want %d", got, keepAlways)
	}
	if !slices.IsSortedFunc(s.State().Backups, func(a, b Info) int { return b.At.Compare(a.At) }) {
		t.Error("not the newest first")
	}
}

// A backup that can't be restored or doesn't arrive as it was is a failure, and the first isn't even
// saved: with a lock, one an hour would fill the bucket.
func TestUnusableBackup(t *testing.T) {
	dir := fill(t)
	whole := read(t, dir, "archive/2026-12-01.json.gz")
	put(t, dir, "archive/2026-12-01.json.gz", "cut sh")
	storage := &memory{files: map[string][]byte{}}
	s := &Service{Dir: dir, Storage: storage, Key: key, Zone: zurich, Log: quiet}
	s.nightly(t.Context())
	if p := s.State().Problem; !strings.Contains(p, "archive/2026-12-01.json.gz is damaged") || len(storage.files) != 0 {
		t.Errorf("with a damaged file: problem %q, %d files saved", p, len(storage.files))
	}
	put(t, dir, "archive/2026-12-01.json.gz", whole)
	if _, _, err := (&Service{Dir: dir, Storage: changing{storage}, Key: key, Zone: zurich, Log: quiet}).make(t.Context()); err == nil {
		t.Error("changed on the way: no error")
	}
}

// changing is a storage that damages what it gets.
type changing struct{ *memory }

func (c changing) Put(ctx context.Context, name string, data []byte) error {
	return c.memory.Put(ctx, name, append(bytes.Clone(data), 0))
}

// While the storage can't be reached after a start, it is asked once an hour; once it answers, that is
// no problem any more, also if no backup is due.
func TestUnreachableAtStart(t *testing.T) {
	now := time.Date(2027, 1, 10, 12, 0, 0, 0, zurich)
	storage := &memory{files: map[string][]byte{now.Add(-8 * time.Hour).UTC().Format(nameForm): {1}}, locked: true, err: errors.New("down")}
	s := &Service{Dir: fill(t), Storage: storage, Key: key, Zone: zurich, Log: quiet, now: func() time.Time { return now }}
	s.nightly(t.Context())
	storage.err = nil
	now = now.Add(5 * time.Minute)
	s.nightly(t.Context())
	if state := s.State(); !strings.Contains(state.Problem, "down") || state.Listed {
		t.Errorf("asked again after five minutes: %+v", state)
	}
	now = now.Add(time.Hour)
	s.nightly(t.Context())
	if state := s.State(); state.Problem != "" || len(state.Backups) != 1 {
		t.Errorf("an hour later: %+v", state)
	}
}
