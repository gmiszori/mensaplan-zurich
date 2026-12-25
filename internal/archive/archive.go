// Package archive keeps the menus of past days on the server, after the store forgets them
// (menu.Store.Prune). The site only shows today and the days ahead; past days are read only on
// the admin page.
//
// Each day is one gzipped JSON file, data/archive/YYYY-MM-DD.json.gz, with every canteen's
// menus of that day (about 15 KB, some 5 MB a year). Nothing is ever deleted: the archive is
// for looking back later (which canteen served what, and when).
//
// Once loaded (Load), it also knows, for each canteen, the first day it has menus of and the
// first day it served each dish (by DishKey): the page marks a dish no canteen's past menus
// have as new. And it knows which meals each canteen served on each day, for the list of those
// that usually serve one on a weekday but don't this time.
package archive

import (
	"compress/gzip"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"mensaplan/internal/menu"
)

var fileName = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}\.json\.gz$`)

// Archive is a folder of past days' menus.
type Archive struct {
	Dir string

	mu     sync.RWMutex
	loaded bool
	since  map[string]string            // canteen -> the first day it has dishes in the archive
	first  map[string]map[string]string // canteen -> dish key -> the first day it was served
	meals  map[string]map[string]Meals  // day -> canteen -> what it served
}

// Meals says which meals a canteen served on a day.
type Meals struct{ Lunch, Dinner bool }

// DishKey is what makes two dishes the same: their German name (or else the English one),
// ignoring case and spacing.
func DishKey(d menu.Dish) string {
	return strings.Join(strings.Fields(strings.ToLower(d.Name.In("de"))), " ")
}

// Load reads every archived day, to answer Since, FirstServed and Served. Days saved later are added
// as they are saved. A day that can't be read is skipped.
func (a *Archive) Load() error {
	files, err := a.files()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loaded = true
	a.since, a.first, a.meals = map[string]string{}, map[string]map[string]string{}, map[string]map[string]Meals{}
	for _, f := range files {
		date := strings.TrimSuffix(f.name, ".json.gz")
		if canteens, err := a.read(date); err == nil {
			a.note(date, canteens)
		}
	}
	return err
}

// Since is the first day the archive has dishes of canteen, "" if none.
func (a *Archive) Since(canteen string) string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.since[canteen]
}

// FirstServed is the first day the archive has canteen serving the dish with key (DishKey),
// "" if never.
func (a *Archive) FirstServed(canteen, key string) string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.first[canteen][key]
}

// Served says which meals canteen served on a day, neither for a day the archive doesn't have.
func (a *Archive) Served(canteen, date string) Meals {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.meals[date][canteen]
}

// note adds a day to what Since, FirstServed and Served know. a.mu must be held.
func (a *Archive) note(date string, canteens map[string]menu.Day) {
	a.meals[date] = map[string]Meals{}
	for id, day := range canteens {
		a.meals[date][id] = Meals{Lunch: len(day.Lunch.Dishes) > 0, Dinner: len(day.Dinner.Dishes) > 0}
		for _, meal := range []menu.Meal{day.Lunch, day.Dinner} {
			for _, d := range meal.Dishes {
				if a.since[id] == "" || date < a.since[id] {
					a.since[id] = date
				}
				if a.first[id] == nil {
					a.first[id] = map[string]string{}
				}
				if key := DishKey(d); a.first[id][key] == "" || date < a.first[id][key] {
					a.first[id][key] = date
				}
			}
		}
	}
}

// Days lists the archived days, oldest first.
func (a *Archive) Days() ([]string, error) {
	files, err := a.files()
	days := make([]string, len(files))
	for i, f := range files {
		days[i] = strings.TrimSuffix(f.name, ".json.gz")
	}
	return days, err
}

// Day reads the menus of an archived day (YYYY-MM-DD), by canteen.
func (a *Archive) Day(date string) (map[string]menu.Day, error) {
	if !fileName.MatchString(date + ".json.gz") {
		return nil, os.ErrNotExist
	}
	return a.read(date)
}

// read loads one archived day.
func (a *Archive) read(date string) (map[string]menu.Day, error) {
	f, err := os.Open(filepath.Join(a.Dir, date+".json.gz"))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	var saved struct {
		Canteens map[string]menu.Day `json:"canteens"`
	}
	err = json.NewDecoder(z).Decode(&saved)
	return saved.Canteens, err
}

// Save adds days (date -> canteen -> menus) to the archive, replacing a day that is there
// already.
func (a *Archive) Save(days map[string]map[string]menu.Day) error {
	if len(days) == 0 {
		return nil
	}
	if err := os.MkdirAll(a.Dir, 0o755); err != nil {
		return err
	}
	for _, date := range slices.Sorted(maps.Keys(days)) {
		if !fileName.MatchString(date + ".json.gz") {
			continue
		}
		if err := a.write(date, days[date]); err != nil {
			return err
		}
		a.mu.Lock()
		if a.loaded {
			a.note(date, days[date])
		}
		a.mu.Unlock()
	}
	return nil
}

// write saves one day: a temporary file, synced and renamed, so a crash never leaves half a
// day behind.
func (a *Archive) write(date string, canteens map[string]menu.Day) error {
	path := filepath.Join(a.Dir, date+".json.gz")
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	z := gzip.NewWriter(f)
	err = json.NewEncoder(z).Encode(struct {
		Date     string              `json:"date"`
		Canteens map[string]menu.Day `json:"canteens"`
	}{date, canteens})
	if closeErr := z.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// Size is how much the archive takes, in bytes, and how many days it holds.
func (a *Archive) Size() (bytes int64, days int, err error) {
	files, err := a.files()
	for _, f := range files {
		bytes += f.size
	}
	return bytes, len(files), err
}

type file struct {
	name string
	size int64
}

// files lists the archived days, oldest first (os.ReadDir sorts by name).
func (a *Archive) files() ([]file, error) {
	entries, err := os.ReadDir(a.Dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var files []file
	for _, e := range entries {
		if !fileName.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, file{e.Name(), info.Size()})
	}
	return files, nil
}
