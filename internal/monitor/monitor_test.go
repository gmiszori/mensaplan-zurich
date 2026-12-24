package monitor

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var zurich, _ = time.LoadLocation("Europe/Zurich")

// open returns a Monitor whose clock is *now.
func open(t *testing.T, path string, now *time.Time) *Monitor {
	t.Helper()
	m, err := openAt(path, zurich, func() time.Time { return *now })
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestMiddleware(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 30, 0, zurich)
	m := open(t, filepath.Join(t.TempDir(), "monitor.json"), &now)
	h := m.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/photos/aa.jpg":
			http.Error(w, "photo unavailable", http.StatusBadGateway)
		case "/wp-login.php":
			http.NotFound(w, r)
		case "/panic":
			panic("boom")
		default:
			_, _ = w.Write([]byte("ok")) // no WriteHeader: 200
		}
	}))
	for _, path := range []string{"/", "/", "/static/app.js", "/photos/aa.jpg", "/healthz", "/admin/data.json", "/api/days", "/wp-login.php"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("the handler's panic was swallowed")
			}
		}()
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/panic", nil))
	}()

	s := m.Snapshot()
	if len(s.Minutes) != 1 {
		t.Fatalf("%d minutes, want 1", len(s.Minutes))
	}
	b := s.Minutes[0]
	want := [groupCount]int{GroupPage: 2, GroupStatic: 1, GroupPhotos: 1, GroupAPI: 1, GroupHealth: 1, GroupAdmin: 1, GroupOther: 2}
	if b.Requests != want {
		t.Errorf("requests by group %v, want %v", b.Requests, want)
	}
	if b.Status != [5]int{0, 6, 0, 1, 2} {
		t.Errorf("requests by status class %v, want 6x 2xx, 1x 4xx, 2x 5xx (the 502 and the panic)", b.Status)
	}
	if n := sum(b.PageTime[:]); n != 2 {
		t.Errorf("%d page durations, want 2", n)
	}
	// The day counts visitors' requests: without the health check and the admin page.
	if d := s.Days["2026-12-14"]; d.Requests != 7 || d.Errors != 2 {
		t.Errorf("day totals %+v, want 7 requests, 2 errors", d)
	}
}

func sum(xs []int) int {
	n := 0
	for _, x := range xs {
		n += x
	}
	return n
}

// A minute's bucket is used again a week later; the old counts must not carry over.
func TestMinuteReused(t *testing.T) {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, zurich)
	m := open(t, filepath.Join(t.TempDir(), "monitor.json"), &now)
	m.observe(GroupPage, 200, time.Millisecond)
	m.observe(GroupPage, 200, time.Millisecond)
	now = now.Add(7 * 24 * time.Hour)
	m.observe(GroupPage, 200, time.Millisecond)
	s := m.Snapshot()
	if len(s.Minutes) != 1 || s.Minutes[0].Requests[GroupPage] != 1 || s.Minutes[0].At != now.Unix() {
		t.Errorf("minutes %+v, want one with 1 request at %d", s.Minutes, now.Unix())
	}
}

func TestPrune(t *testing.T) {
	now := time.Date(2026, 9, 1, 12, 0, 0, 0, zurich)
	m := open(t, filepath.Join(t.TempDir(), "monitor.json"), &now)
	m.observe(GroupPage, 200, 0)
	m.RecordRun(Run{Start: now})
	now = now.AddDate(0, 0, 8)
	m.RecordRun(Run{Start: now, ETH: "timeout"})
	s := m.Snapshot()
	if len(s.Runs) != 1 || s.Runs[0].ETH != "timeout" {
		t.Errorf("runs %+v, want only the one within 7 days", s.Runs)
	}
	if len(s.Minutes) != 0 {
		t.Errorf("minutes older than 7 days kept: %+v", s.Minutes)
	}
	if d := s.Days["2026-09-09"]; d.Refreshes != 1 || d.RefreshFailures != 1 {
		t.Errorf("day totals %+v, want 1 refresh, 1 failed", d)
	}
	now = now.AddDate(0, 0, KeepDays)
	m.RecordRun(Run{Start: now})
	if _, ok := m.Snapshot().Days["2026-09-01"]; ok {
		t.Errorf("a day older than %d days was kept", KeepDays)
	}
}

func TestSaveAndOpen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "monitor.json")
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, zurich)
	m := open(t, path, &now)
	m.observe(GroupPage, 200, 30*time.Millisecond)
	m.Sample()
	m.RecordRun(Run{Start: now, Took: time.Second, Pages: []Page{{Canteen: "a", Meal: "lunch", Result: PageEmpty}}})
	m.CountPhoto(PhotoGone)
	m.CountUsage(map[string]string{"lang": "de", "app": "yes"})
	if at := m.Snapshot().Days[now.In(m.zone).Format(time.DateOnly)].Usage; at["at="+now.In(m.zone).Truncate(10*time.Minute).Format("15:04")] != 1 || at["lang=de"] != 1 {
		t.Errorf("usage counted: %v", at)
	}
	if err := m.Save(); err != nil {
		t.Fatal(err)
	}

	now = now.Add(time.Minute)
	again := open(t, path, &now)
	s := again.Snapshot()
	if len(s.Minutes) != 1 || s.Minutes[0].Requests[GroupPage] != 1 || s.Minutes[0].PageTime[3] != 1 { // 30 ms: the 25-50 ms bucket
		t.Errorf("minutes after reopening: %+v", s.Minutes)
	}
	if len(s.Runs) != 1 || s.Runs[0].Pages[0].Result != PageEmpty {
		t.Errorf("runs after reopening: %+v", s.Runs)
	}
	d := s.Days["2026-12-14"]
	if d.PhotoGone != 1 || d.Usage["reports"] != 1 || d.Usage["lang=de"] != 1 || d.Usage["app=yes"] != 1 {
		t.Errorf("day after reopening: %+v", d)
	}
}

// An unreadable file is moved aside, and the server starts with an empty history.
func TestBrokenFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "monitor.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"minutes":[`), 0o644); err != nil {
		t.Fatal(err)
	}
	m, err := Open(path, zurich)
	if err != nil {
		t.Fatal(err)
	}
	if m.Moved() == "" {
		t.Fatal("broken file not moved aside")
	}
	if _, err := os.Stat(m.Moved()); err != nil {
		t.Errorf("moved file missing: %v", err)
	}
	if s := m.Snapshot(); len(s.Minutes)+len(s.Days)+len(s.Runs) != 0 {
		t.Errorf("history not empty: %+v", s)
	}
}

func TestMaxRuns(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "monitor.json"), time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	for i := range maxRuns + 5 {
		m.RecordRun(Run{Start: time.Now(), Took: time.Duration(i), Manual: true, Only: []string{"a"}})
	}
	if runs := m.Snapshot().Runs; len(runs) != maxRuns || runs[maxRuns-1].Took != maxRuns+4 {
		t.Errorf("%d runs kept, want the latest %d", len(runs), maxRuns)
	}
}

func TestLogRing(t *testing.T) {
	var out bytes.Buffer
	ring := NewLogRing(slog.NewTextHandler(&out, nil))
	log := slog.New(ring).With("part", "photos")
	log.Info("refresh done")
	log.Warn("ETH refresh failed", "err", "timeout")
	log.WithGroup("g").Error("photo download failed", "key", "aa")
	if !strings.Contains(out.String(), "refresh done") || !strings.Contains(out.String(), "photo download failed") {
		t.Errorf("records not passed on:\n%s", &out)
	}
	got := ring.Entries()
	if len(got) != 2 {
		t.Fatalf("%d entries, want the warning and the error", len(got))
	}
	if got[0].Message != "photo download failed" || got[0].Attrs != "part=photos g.key=aa" {
		t.Errorf("newest entry %+v", got[0])
	}
	if got[1].Level != slog.LevelWarn || got[1].Attrs != "part=photos err=timeout" {
		t.Errorf("older entry %+v", got[1])
	}
	log.Error("long", "err", strings.Repeat("ä", maxAttrs))
	if e := ring.Entries()[0]; len(e.Attrs) > maxAttrs+10 || len(e.Field("err")) > maxAttrs+10 || !strings.HasSuffix(e.Attrs, "ä…") {
		t.Errorf("a long error is kept with %d bytes", len(e.Attrs))
	}
	for range keepLogs + 10 {
		log.Error("again")
	}
	if n := len(ring.Entries()); n != keepLogs {
		t.Errorf("%d entries kept, want %d", n, keepLogs)
	}
}

// What was acknowledged, and when the latest server error was, outlast a restart. A file from
// before they were saved has the error's minute.
func TestAcknowledge(t *testing.T) {
	path := filepath.Join(t.TempDir(), "monitor.json")
	now := time.Date(2026, 12, 17, 11, 55, 20, 0, zurich)
	m := open(t, path, &now)
	m.observe(GroupPhotos, 502, time.Millisecond)
	failed := now
	now = now.Add(time.Second)
	m.Acknowledge(now.Add(time.Hour)) // the future can't be acknowledged
	m.Acknowledge(now.Add(-time.Hour))
	if err := m.Save(); err != nil {
		t.Fatal(err)
	}
	if s := open(t, path, &now).Snapshot(); !s.LastError.Equal(failed) || !s.Acked.Equal(now) {
		t.Errorf("after a restart: last error %v, acknowledged %v; want %v, %v", s.LastError, s.Acked, failed, now)
	}

	old := `{"version":1,"minutes":[{"t":1797504900,"r":[0,0,1,0,0,0,0,0],"s":[0,0,0,0,1]},{"t":1797504960,"r":[1,0,0,0,0,0,0,0],"s":[0,1,0,0,0]}]}`
	if err := os.WriteFile(path, []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	if s := open(t, path, &now).Snapshot(); s.LastError.Unix() != 1797504959 || !s.Acked.IsZero() {
		t.Errorf("a file of version 1: last error %v, acknowledged %v", s.LastError, s.Acked)
	}
}

// Pages acknowledged as empty stay so over a restart and while they fail, until one has dishes.
func TestAcknowledgeEmpty(t *testing.T) {
	path := filepath.Join(t.TempDir(), "monitor.json")
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, zurich)
	m := open(t, path, &now)
	run := func(result string) {
		m.RecordRun(Run{Start: now, Pages: []Page{{Canteen: "a", Meal: "lunch", Result: result}, {Canteen: "a", Meal: "dinner", Result: PageOK}}})
	}
	m.AcknowledgeEmpty([]string{"b/lunch", "a/lunch"})
	m.AcknowledgeEmpty([]string{"a/lunch"})
	if err := m.Save(); err != nil {
		t.Fatal(err)
	}
	m = open(t, path, &now)
	for _, step := range []struct{ result, want string }{
		{PageEmpty, "a/lunch b/lunch"}, {PageFailed, "a/lunch b/lunch"}, {PageOK, "b/lunch"}, {PageEmpty, "b/lunch"},
	} {
		run(step.result)
		if got := strings.Join(m.Snapshot().AckedEmpty, " "); got != step.want {
			t.Errorf("after %s: %q, want %q", step.result, got, step.want)
		}
	}
}

func TestBusiestUsage(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 5, 0, 0, zurich)
	m := open(t, filepath.Join(t.TempDir(), "monitor.json"), &now)
	report := map[string]string{"lang": "de"}
	for range 3 {
		m.CountUsage(report) // 12:00 today
	}
	now = now.AddDate(0, 0, -2).Add(-time.Hour)
	for range 5 {
		m.CountUsage(report) // 11:00 two days ago
	}
	now = now.AddDate(0, 0, -10)
	for range 9 {
		m.CountUsage(report) // too long ago
	}
	now = time.Date(2026, 12, 14, 12, 5, 0, 0, zurich)
	if got := m.BusiestUsage(7); got != 5 {
		t.Errorf("busiest 10 minutes of a week: %d, want 5", got)
	}
	if got := m.BusiestUsage(1); got != 3 {
		t.Errorf("busiest 10 minutes of today: %d, want 3", got)
	}
}

// Sample measures the data directory, by what is in it, again only after storageEvery.
func TestStorage(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, n int) {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, make([]byte, n), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("photos/aa/1.jpg", 3000)
	write("menus.json", 2000)
	write("archive/2026-12.json", 500)
	write("logs/x.log", 100)
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	m, err := openAt(filepath.Join(t.TempDir(), "monitor.json"), time.UTC, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	m.SetStorageDir(dir)
	m.Sample()
	got := *m.Snapshot().Days["2026-12-14"].Storage
	if got.Photos != 3000 || got.Menus != 2000 || got.Archive != 500 || got.Other != 100 || got.Total() != 5600 || got.Free == 0 {
		t.Errorf("storage %+v", got)
	}
	write("menus.json", 4000)
	now = now.Add(storageEvery - time.Second)
	m.Sample()
	if got := m.Snapshot().Days["2026-12-14"].Storage.Menus; got != 2000 {
		t.Errorf("measured again too soon: menus %d", got)
	}
	now = now.Add(time.Second)
	m.Sample()
	if got := m.Snapshot().Days["2026-12-14"].Storage.Menus; got != 4000 {
		t.Errorf("not measured again: menus %d", got)
	}
}
