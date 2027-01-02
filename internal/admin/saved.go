package admin

import (
	"cmp"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
)

// This file is the page's part "Data": what the data directory holds, and /admin/saved.json, the
// saved menus: those the site shows (menu.Store) and those of past days (archive.Archive).

// Limits of an answer to a search: the dishes listed, and the menus listed for each.
const (
	maxFound  = 100
	maxServed = 30
)

// storedRow is something the data directory holds.
type storedRow struct {
	Name, Where string // what it is, and its file or folder
	Holds       string // how much, e.g. "16 days, 602 dishes"
	Size        string
}

// savedDay is the menus of one day.
type savedDay struct {
	Day      string         `json:"day"`      // YYYY-MM-DD
	Archived bool           `json:"archived"` // from the archive, not the menus the site shows
	Days     []string       `json:"days"`     // every day with menus, oldest first
	Canteens []savedCanteen `json:"canteens"` // those with menus on it, in the catalog's order
}

type savedCanteen struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	menu.Day
}

// foundDishes answers a search: the dishes on the most menus first.
type foundDishes struct {
	Total      int         `json:"total"` // how many dishes match, of which at most maxFound are listed
	Dishes     []foundDish `json:"dishes"`
	Unreadable int         `json:"unreadable"` // archived days that couldn't be read
}

type foundDish struct {
	Name   menu.Text `json:"name"`
	Times  int       `json:"times"`  // on how many menus it is
	First  string    `json:"first"`  // the first day
	Served []serving `json:"served"` // the newest maxServed of them, newest first
}

type serving struct {
	Date    string `json:"date"`
	Canteen string `json:"canteen"`
	Meal    string `json:"meal"`
}

// saved answers GET /admin/saved.json. With ?day=YYYY-MM-DD (or without it: today) it has that
// day's menus; with ?find= the dishes whose name or description has all of its words, in one
// canteen with &canteen=.
func (p *Page) saved(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var answer any
	if q.Has("find") {
		answer = p.find(q.Get("find"), q.Get("canteen"))
	} else {
		day := q.Get("day")
		if day == "" {
			day = time.Now().In(p.Zone).Format(time.DateOnly)
		}
		if _, err := time.Parse(time.DateOnly, day); err != nil {
			http.Error(w, "not a day", http.StatusBadRequest)
			return
		}
		saved, err := p.savedDay(day)
		if err != nil {
			p.Log.Error("reading an archived day failed", "day", day, "err", err)
			http.Error(w, "this day can't be read", http.StatusInternalServerError)
			return
		}
		answer = saved
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(answer)
}

// archived lists the days in the archive, oldest first.
func (p *Page) archived() []string {
	if p.Archive == nil {
		return nil
	}
	days, _ := p.Archive.Days()
	return days
}

// savedDays lists every day with menus, oldest first.
func (p *Page) savedDays() []string {
	days := append(p.archived(), p.Store.Dates()...)
	slices.Sort(days)
	return slices.Compact(days)
}

func (p *Page) savedDay(day string) (savedDay, error) {
	out := savedDay{Day: day, Days: p.savedDays(), Canteens: []savedCanteen{}}
	menus := p.Store.On(day)
	if archived := p.archived(); len(menus) == 0 {
		// The file is opened by its own name from the archive's list, never by what was asked for.
		if i := slices.Index(archived, day); i >= 0 {
			var err error
			if menus, err = p.Archive.Day(archived[i]); err != nil {
				return out, err
			}
			out.Archived = true
		}
	}
	for _, id := range p.canteenOrder(menus) {
		if !menus[id].Empty() {
			out.Canteens = append(out.Canteens, savedCanteen{id, p.canteenName(id), menus[id]})
		}
	}
	return out, nil
}

// canteenOrder lists the canteens of a day's menus in the catalog's order, then those that are no
// longer in it.
func (p *Page) canteenOrder(menus map[string]menu.Day) []string {
	var order, gone []string
	for _, c := range p.Catalog.Canteens {
		if _, ok := menus[c.ID]; ok {
			order = append(order, c.ID)
		}
	}
	for id := range menus {
		if !slices.Contains(order, id) {
			gone = append(gone, id)
		}
	}
	slices.Sort(gone)
	return append(order, gone...)
}

func (p *Page) canteenName(id string) string {
	for _, c := range p.Catalog.Canteens {
		if c.ID == id {
			return c.Name
		}
	}
	return id
}

// find looks through every saved day. One search runs at a time: each reads the whole archive,
// a day after the other, and keeps only what it found.
func (p *Page) find(text, canteen string) foundDishes {
	p.finding.Lock()
	defer p.finding.Unlock()
	words := strings.Fields(strings.ToLower(text))
	matches := func(d menu.Dish) bool {
		in := strings.ToLower(strings.Join([]string{d.Name.EN, d.Name.DE, d.Description.EN, d.Description.DE}, "\n"))
		return !slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(in, word) })
	}
	out := foundDishes{Dishes: []foundDish{}}
	found := map[string]*foundDish{}
	add := func(date string, menus map[string]menu.Day) {
		for _, id := range p.canteenOrder(menus) {
			if canteen != "" && id != canteen {
				continue
			}
			for _, meal := range []struct {
				name   string
				dishes []menu.Dish
			}{{"lunch", menus[id].Lunch.Dishes}, {"dinner", menus[id].Dinner.Dishes}} {
				for _, d := range meal.dishes {
					if !matches(d) {
						continue
					}
					key := archive.DishKey(d)
					dish := found[key]
					if dish == nil {
						dish = &foundDish{First: date}
						found[key] = dish
					}
					dish.Name = d.Name // as it was written last
					dish.Times++
					dish.Served = append(dish.Served, serving{date, p.canteenName(id), meal.name})
				}
			}
		}
	}
	shown := p.Store.Dates()
	archived := p.archived()
	for _, date := range p.savedDays() {
		if slices.Contains(shown, date) {
			add(date, p.Store.On(date))
		} else if slices.Contains(archived, date) {
			menus, err := p.Archive.Day(date)
			if err != nil {
				out.Unreadable++
				continue
			}
			add(date, menus)
		}
	}
	for _, dish := range found {
		slices.Reverse(dish.Served)
		dish.Served = dish.Served[:min(len(dish.Served), maxServed)]
		out.Dishes = append(out.Dishes, *dish)
	}
	slices.SortFunc(out.Dishes, func(a, b foundDish) int {
		return cmp.Or(b.Times-a.Times, strings.Compare(b.Served[0].Date, a.Served[0].Date), strings.Compare(a.Name.In("en"), b.Name.In("en")), strings.Compare(a.Name.DE, b.Name.DE))
	})
	out.Total = len(out.Dishes)
	out.Dishes = out.Dishes[:min(out.Total, maxFound)]
	return out
}

// stored lists what the data directory holds, with the sizes measured last.
func (p *Page) stored(snap monitor.Snapshot, now time.Time) []storedRow {
	var size monitor.Storage
	chains := 0
	for _, back := range []int{1, 0} { // just after midnight, today's aren't measured yet
		day := snap.Days[now.AddDate(0, 0, -back).Format(time.DateOnly)]
		if day.Storage != nil {
			size, chains = *day.Storage, day.SyncChains
		}
	}
	short := func(date string) string {
		t, err := time.Parse(time.DateOnly, date)
		if err != nil {
			return date
		}
		return t.Format("02.01.2006")
	}
	span := func(days []string) string {
		if len(days) == 0 {
			return "nothing yet"
		}
		return fmt.Sprintf("%s, %s to %s", counted(len(days), "day"), short(days[0]), short(days[len(days)-1]))
	}
	return []storedRow{
		{"Menus the site shows", "menus.json", span(p.Store.Dates()), bytesText(size.Menus)},
		{"Menus of past days", "archive/", span(p.archived()), bytesText(size.Archive)},
		{"Dish photos", "photos/", count(p.Photos.Status().Files) + " files, for the dishes on the menus", bytesText(size.Photos)},
		{"Other allergen names", "allergens.json", counted(len(p.Allergens.List()), "name") + ", and what they stand for", ""},
		{"Sync chains", "sync/", counted(chains, "chain") + ", encrypted: only the visitors' devices can read them", ""},
		{"Statistics and refreshes", "monitor.json", fmt.Sprintf("totals of %s, as shown on this page", counted(len(snap.Days), "day")), ""},
		{"Warnings and errors", "logs/", "those of the last 30 days", bytesText(size.Other) + " with the three above"},
	}
}
