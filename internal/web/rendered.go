package web

import (
	"bytes"
	"errors"
	"net/url"
	"slices"
	"sync"
	"time"
)

// This file keeps the pages just made, compressed too. Making one takes the server some 20
// milliseconds on a day with full menus, and is the same work for every visitor, as the page is
// the same for all. Cloudflare keeps pages too, but not for every address: one with something
// added to it is another page to it. And Caddy would compress a page again for every visitor:
// with a few hundred of them at the same moment, it ran out of memory.

// keepRendered is how long a page is used again: as long as Cloudflare does (see sendPage).
const keepRendered = time.Minute

// rendered is the pages made in the last keepRendered, by what they show. The zero value is
// ready to use.
type rendered struct {
	mu      sync.Mutex
	changes uint64 // the store's when the pages were made (menu.Store.Changes)
	pages   map[string]*keptPage
}

// keptPage is a page's place in rendered: mu is held while it is made, so those who ask for it
// meanwhile wait, and those who ask for another page don't.
type keptPage struct {
	mu   sync.Mutex
	made time.Time
	page *renderedPage // nil until it is made
}

// get returns the page kept for key, or makes it: also when the menus (changes) or the date
// changed since.
func (r *rendered) get(key string, now time.Time, changes func() uint64, render func() (*renderedPage, error)) (*renderedPage, error) {
	r.mu.Lock()
	// Read before the menus: if they change meanwhile, the next request makes the page again.
	if c := changes(); r.pages == nil || c != r.changes {
		r.changes, r.pages = c, map[string]*keptPage{}
	}
	kept := r.pages[key]
	if kept == nil {
		kept = &keptPage{}
		r.pages[key] = kept
	}
	r.mu.Unlock()

	kept.mu.Lock()
	defer kept.mu.Unlock()
	if kept.page != nil && now.Sub(kept.made) < keepRendered && now.Format(time.DateOnly) == kept.made.Format(time.DateOnly) {
		return kept.page, nil
	}
	page, err := render()
	if err == nil {
		kept.made, kept.page = now, page
	}
	return page, err
}

// pageKey names what the page for the query q shows, if that page is kept: one of a day offered,
// or of no day, in either meal. There are few of these, so they can't fill the memory. A day or
// meal that can't be read shows the same page whatever it is (see buildPage), and a link to a dish
// only has another preview (see renderedPage). Not kept is a day without menus, which the page
// names, nor any page while its links have the request's address (see siteURL).
func (s *Server) pageKey(q url.Values) (key string, kept bool) {
	day, meal := q.Get("day"), q.Get("meal")
	if meal != "lunch" && meal != "dinner" {
		meal = ""
	}
	if _, err := time.Parse(time.DateOnly, day); day != "" && err != nil {
		day = "unreadable"
	} else if day != "" && !slices.Contains(s.Store.Dates(), day) {
		return "", false
	}
	return day + " " + meal, s.Domain != "" && s.Domain != "localhost"
}

// render makes a page's HTML.
func (s *Server) render(data pageData) ([]byte, error) { return s.execute("page.html", data) }

func (s *Server) execute(name string, data pageData) ([]byte, error) {
	var b bytes.Buffer
	if err := s.page.ExecuteTemplate(&b, name, data); err != nil {
		return nil, err
	}
	return bytes.Clone(b.Bytes()), nil // without the room the buffer grew
}

// renderedPage is a page made to be kept. Of its HTML, only the link preview depends on the dish a
// shared link names, so the parts before and after it are used for all of them.
type renderedPage struct {
	data          pageData
	before, after []byte
	// The same compressed (see deflated), and the whole page with its own preview.
	beforeZ, afterZ []byte
	html, gzip      []byte
}

var errNoPreview = errors.New("no link preview in the page")

// renderKept makes a page to be kept.
func (s *Server) renderKept(data pageData) (*renderedPage, error) {
	html, err := s.render(data)
	if err != nil {
		return nil, err
	}
	preview, err := s.execute("preview.html", data)
	if err != nil {
		return nil, err
	}
	before, after, ok := bytes.Cut(html, preview)
	if !ok {
		return nil, errNoPreview
	}
	p := &renderedPage{data: data, before: before, after: after, beforeZ: deflated(before, false), afterZ: deflated(after, true), html: html}
	p.gzip = p.compressed(preview)
	return p, nil
}

// withDish is the page as the link to a dish shows it: with the preview of that dish, if it is
// on the page's menus (see pageData.dishPreview).
func (s *Server) withDish(p *renderedPage, dish, lang string) (html, gzip []byte, err error) {
	data := p.data
	data.dishPreview(dish, lang)
	if data.Preview == p.data.Preview {
		return p.html, p.gzip, nil
	}
	preview, err := s.execute("preview.html", data)
	if err != nil {
		return nil, nil, err
	}
	return slices.Concat(p.before, preview, p.after), p.compressed(preview), nil
}

// compressed is the page with the given preview, as a gzip file.
func (p *renderedPage) compressed(preview []byte) []byte {
	return gzipFile([][]byte{p.beforeZ, stored(preview), p.afterZ}, p.before, preview, p.after)
}
