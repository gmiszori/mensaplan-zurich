package web

import (
	"bytes"
	"net/url"
	"slices"
	"sync"
	"time"
)

// This file keeps the pages just made. Making one takes the server some milliseconds on a day
// with full menus, and is the same work for every visitor, as the page is the same for all.
// Cloudflare keeps pages too, but not for every address: one with something added to it is
// another page to it.

// keepRendered is how long a page is used again: as long as Cloudflare does (see sendPage).
const keepRendered = time.Minute

// rendered is the pages made in the last keepRendered, by what they show. The zero value is
// ready to use.
type rendered struct {
	mu      sync.Mutex
	changes uint64 // the store's when the pages were made (menu.Store.Changes)
	pages   map[string]renderedPage
}

type renderedPage struct {
	made time.Time
	html []byte
}

// get returns the page kept for key, or makes it: also when the menus (changes) or the date
// changed since. Those who ask for a page being made wait for it.
func (r *rendered) get(key string, now time.Time, changes func() uint64, render func() ([]byte, error)) ([]byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Read before the menus: if they change meanwhile, the next request makes the page again.
	if c := changes(); r.pages == nil || c != r.changes {
		r.changes, r.pages = c, map[string]renderedPage{}
	}
	if p, ok := r.pages[key]; ok && now.Sub(p.made) < keepRendered && now.Format(time.DateOnly) == p.made.Format(time.DateOnly) {
		return p.html, nil
	}
	html, err := render()
	if err == nil {
		r.pages[key] = renderedPage{made: now, html: html}
	}
	return html, err
}

// keepsRendered says whether the page for the query q is kept: one of a day offered, or of no
// day, in either meal. There are few of these, so they can't fill the memory. Not a link to a dish,
// whose preview is its own, nor any page while its links have the request's address (see siteURL).
func (s *Server) keepsRendered(q url.Values) bool {
	day := q.Get("day")
	return s.Domain != "" && s.Domain != "localhost" && q.Get("dish") == "" &&
		slices.Contains([]string{"", "lunch", "dinner"}, q.Get("meal")) &&
		(day == "" || slices.Contains(s.Store.Dates(), day))
}

// render makes a page's HTML.
func (s *Server) render(data pageData) ([]byte, error) {
	var b bytes.Buffer
	if err := s.page.Execute(&b, data); err != nil {
		return nil, err
	}
	return bytes.Clone(b.Bytes()), nil // without the room the buffer grew
}
