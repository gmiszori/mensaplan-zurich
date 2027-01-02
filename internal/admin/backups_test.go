package admin

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/backup"
	"mensaplan/internal/backup/backuptest"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
)

// The section about the backups, from none set up to one restored.
func TestBackups(t *testing.T) {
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
	if err := mon.Save(); err != nil {
		t.Fatal(err)
	}
	p := &Page{Monitor: mon, Photos: &photos.Handler{Dir: dir, Lookup: store.PhotoURL}, Store: store, Catalog: &catalog.Catalog{},
		Zone: time.UTC, StaleAfter: time.Hour, Log: slog.New(slog.DiscardHandler)}
	page := func() string {
		w := httptest.NewRecorder()
		p.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/admin", nil))
		return w.Body.String()
	}
	post := func(what, name string, header ...string) int {
		r := httptest.NewRequest(http.MethodPost, "/admin/backup", strings.NewReader(url.Values{"do": {what}, "name": {name}}.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if len(header) == 2 {
			r.Header.Set(header[0], header[1])
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(w, r)
		return w.Code
	}
	// done waits until nothing runs and returns the section's last line.
	done := func() string {
		for range 500 {
			if p.Backups.State().Doing == "" {
				return p.view().Backups.Last
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("still busy")
		return ""
	}
	if code := post("make", ""); code != http.StatusNotFound || p.view().Problems || !strings.Contains(page(), "Not set up") {
		t.Errorf("without backups: status %d", code)
	}

	server := backuptest.New()
	defer server.Close()
	bucket, err := backup.NewBucket(server.Bucket(), "id", "secret")
	if err != nil {
		t.Fatal(err)
	}
	server.Lock(true)
	restart := make(chan bool, 1)
	p.Backups = &backup.Service{Dir: dir, Storage: bucket, Key: bytes.Repeat([]byte{1}, 32), Zone: time.UTC,
		Log: slog.New(slog.DiscardHandler), Restart: func() { restart <- true }}
	for what, want := range map[string]int{"make": http.StatusForbidden, "": http.StatusBadRequest, "check": http.StatusBadRequest, "delete": http.StatusBadRequest} {
		header := []string{"Sec-Fetch-Site", "same-origin"}
		if what == "make" {
			header[1] = "cross-site" // from another website
		}
		if code := post(what, "mensaplan-20200101T000000Z.backup", header...); code != want {
			t.Errorf("%q: status %d, want %d", what, code, want)
		}
	}

	damaged := "mensaplan-20200101T000000Z.backup"
	server.Put(damaged, []byte("x"))
	if code := post("make", ""); code != http.StatusAccepted {
		t.Fatalf("make: status %d", code)
	}
	if last := done(); !strings.Contains(last, "All of it can be restored: no past days, statistics of 0 days, 0 sync chains") {
		t.Errorf("made: %q", last)
	}
	name := p.Backups.State().Backups[0].Name
	if html := page(); p.view().Problems || strings.Count(html, `data-backup="restore"`) != 2 || !strings.Contains(html, `data-name="`+name+`"`) {
		t.Error("the backup isn't listed, or is a problem")
	} else if !strings.Contains(html, "Locked: the storage refuses") {
		t.Error("the lock isn't shown")
	}
	post("check", damaged)
	if last := done(); !strings.Contains(last, "Wed 01.01.2020 00:00 can't be used: not a backup") || p.view().Backups.LastStatus != "closed" {
		t.Errorf("a damaged one: %q", last)
	}

	server.Lock(false)
	post("make", "")
	if done(); !p.view().Problems || !strings.Contains(page(), "they aren&#39;t locked") || strings.Contains(page(), "Locked: the storage refuses") {
		t.Error("without a lock, nothing needs a look")
	}
	server.Lock(true)

	server.Break(true)
	post("make", "")
	if last := done(); !strings.Contains(last, "no backup made") || !p.view().Problems || !strings.Contains(page(), `<a href="#h-backups">look</a>`) {
		t.Errorf("without storage: %q", last)
	}
	server.Break(false)

	if code := post("restore", name); code != http.StatusAccepted {
		t.Errorf("restore: status %d", code)
	}
	<-restart
	if code := post("make", ""); code != http.StatusConflict || !strings.Contains(page(), "the server restarts") {
		t.Errorf("while it restarts: status %d", code)
	}
	p.Restart = func() { t.Error("restarted during a restore") }
	w := httptest.NewRecorder()
	p.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/admin/restart", nil))
	if w.Code != http.StatusConflict {
		t.Errorf("restart during a restore: status %d", w.Code)
	}
	p.Backups = &backup.Service{Zone: time.UTC} // as started again
	p.Backups.Restored(3, nil)
	if last := done(); !strings.HasSuffix(last, "restored, 3 files put back") {
		t.Errorf("restored: %q", last)
	}
}
