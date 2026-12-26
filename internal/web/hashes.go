package web

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"
)

// This file works out the hashes by which sw.js knows whether a saved page is current.

// pageHash is a short hash of what a day's page shows that can change: its menus (see
// menusHash), the program that renders them (its templates, texts, CSS and JavaScript), and
// whether it sends usage reports, which a restart with STATS changed turns on or off.
// sw.js compares it with the hashes /api/days lists, to know whether its saved copy of a page
// is current.
func pageHash(p pageData) string {
	sum := sha256.New()
	_ = json.NewEncoder(sum).Encode([]any{programVersion(), p.Menus, p.Stats})
	return hex.EncodeToString(sum.Sum(nil)[:6])
}

// menusHash is a short hash of the menus a day's page shows (a photo that arrives later
// included), the canteens listed as not serving and the days in the picker. Not its notice: the page
// that shows this day instead of one without menus has the hash of this day, or it would take its own
// menus for new ones (see checkMenus in saved.js). Nor the footer's time of the last refresh, or the
// meal shown first, which depends on the time of day, nor the program: a deploy leaves it as it is. Opening the site, sw.js compares it between the saved copy shown and a
// newer one, to tell new menus, which show at once, from a deploy, which waits for the next
// start (see menusChanged in sw.js).
func menusHash(p pageData) string {
	sum := sha256.New()
	_ = json.NewEncoder(sum).Encode([]any{p.Date, p.Calendar, p.Canteens, p.Idle})
	return hex.EncodeToString(sum.Sum(nil)[:6])
}

// programVersion is a hash of the running program, which embeds the templates, texts and
// static files, so it changes with any change to how a page looks. Empty if the program
// can't be read; then only changes to the menus change the hashes.
var programVersion = sync.OnceValue(func() string {
	path, err := os.Executable()
	if err != nil {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(sum, f); err != nil {
		return ""
	}
	return hex.EncodeToString(sum.Sum(nil)[:6])
})

// dayHashes lists the hash of each day's page (see pageHash), so sw.js can check all its
// saved copies with one small request instead of downloading each page again. Neither
// browsers nor Cloudflare keep it: it must be current. The header names the version of the static
// files the pages use, which tells sw.js whether the site itself was updated; another one when
// the menus were last fetched (in Unix time), for the footer of pages whose menus stayed the same.
func (s *Server) dayHashes(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Mensaplan-Version", s.version)
	if at := s.lastFetch(); !at.IsZero() {
		w.Header().Set("X-Mensaplan-Updated", strconv.FormatInt(at.Unix(), 10))
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, s.currentHashes(time.Now().In(s.Zone)))
}

// currentHashes is the hash of each day's page, by day. Every open page asks for them every
// minute, or every 10 seconds while offline (see probe in app.js), and working them out means
// building every page, so they are kept until the menus or the date change: a running server's
// hashes depend on nothing else.
func (s *Server) currentHashes(now time.Time) map[string]string {
	s.days.Lock()
	defer s.days.Unlock()
	// Read before the menus: if they change meanwhile, the next request works them out again.
	today, changes := now.Format(time.DateOnly), s.Store.Changes()
	if s.days.hashes != nil && s.days.today == today && s.days.changes == changes {
		return s.days.hashes
	}
	hashes := map[string]string{}
	for _, d := range s.offered(today) {
		hashes[d] = s.buildPage(pageLang, d, "", now).Hash
	}
	s.days.today, s.days.changes, s.days.hashes = today, changes, hashes
	return hashes
}
