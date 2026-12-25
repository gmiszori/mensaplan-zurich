package admin

import (
	"mensaplan/internal/monitor"
)

// This file is the refreshes in the charts' data: how each part of each kept refresh went. The
// page draws them as rows of blocks (history.js).

// refreshData is the kept refreshes, oldest first. What each fetched is in Parts.
type refreshData struct {
	Parts []refreshPart `json:"parts"`
	Runs  []refreshRun  `json:"runs"`
}

// refreshPart is something a refresh fetches: ETH's menus, their portions' weights, or a menu
// page.
type refreshPart struct {
	Name   string `json:"name"`
	Source string `json:"source"` // the target it is fetched with (see target)
}

type refreshRun struct {
	At   int64  `json:"at"` // Unix seconds
	Took string `json:"took"`
	// Seconds is Took as a number, and All says that everything was fetched: the bars in the tile
	// of the last refresh.
	Seconds float64 `json:"seconds"`
	All     bool    `json:"all,omitempty"`
	Failed  bool    `json:"failed"`           // a source or menu page failed
	Manual  bool    `json:"manual,omitempty"` // started on this page
	Photo   bool    `json:"photo,omitempty"`  // started for a deleted photo
	// Results has a character for each part: partOK, partWarn, partFailed or partNone.
	Results string         `json:"results"`
	Texts   map[int]string `json:"texts,omitempty"` // by part: more about its result
	Error   string         `json:"error,omitempty"` // FOOD2050's, when none of it could be read
	// The dishes' detail pages.
	Read         int `json:"read"`
	Cached       int `json:"cached"`
	DetailFailed int `json:"detailFailed"`
}

const (
	partOK     = '+'
	partWarn   = '-' // no dishes, or the weights couldn't be read: the menus are complete
	partFailed = 'x'
	partNone   = '.' // not in this refresh
)

func (p *Page) refreshes(snap monitor.Snapshot) refreshData {
	d := refreshData{Runs: []refreshRun{}, Parts: []refreshPart{
		{"ETH (all canteens)", monitor.TargetETH}, {"ETH portion weights", monitor.TargetETH},
	}}
	type key struct{ canteen, meal string }
	index := map[key]int{}
	for _, c := range p.Catalog.Canteens {
		for _, page := range c.Food2050 {
			index[key{c.ID, page.Meal}] = len(d.Parts)
			d.Parts = append(d.Parts, refreshPart{c.Name + " · " + page.Meal, c.ID})
		}
	}
	for _, r := range snap.Runs {
		run := refreshRun{At: r.Start.Unix(), Took: duration(r.Took), Seconds: round1(r.Took.Seconds()), All: len(r.Only) == 0, Failed: r.Failed(), Manual: r.Manual, Photo: r.Photo, Error: r.Food2050,
			Read: r.DetailsFetched, Cached: r.DetailsCached, DetailFailed: r.DetailsFailed, Texts: map[int]string{}}
		results := make([]byte, len(d.Parts))
		for i := range results {
			results[i] = partNone
		}
		switch {
		case r.ETH != "":
			results[0], run.Texts[0] = partFailed, r.ETH
		case r.Includes(monitor.TargetETH):
			results[0] = partOK
		}
		if r.Portions != nil {
			results[1], run.Texts[1] = partOK, found(*r.Portions)
			if r.Portions.Err != "" {
				results[1], run.Texts[1] = partWarn, "failed: "+r.Portions.Err
			}
		}
		for _, pg := range r.Pages {
			i, ok := index[key{pg.Canteen, pg.Meal}]
			if !ok {
				continue // no longer in the catalog
			}
			switch pg.Result {
			case monitor.PageOK:
				results[i] = partOK
			case monitor.PageEmpty:
				results[i], run.Texts[i] = partWarn, "no dishes in any week"
			case monitor.PageFailed:
				results[i], run.Texts[i] = partFailed, pg.Err
			}
		}
		run.Results = string(results)
		d.Runs = append(d.Runs, run)
	}
	return d
}
