package menu

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// AllergenNames keeps the allergen names of the sources that Allergen doesn't know, and what the
// operator decided on the admin page that each stands for. Until then, the page shows only that a
// dish with one has more allergens than it names: the name may well be another word for one of the
// 14, which a visitor who filters that one out would take for something else.
//
// A nil *AllergenNames works as an empty one.
type AllergenNames struct {
	path  string
	moved string // where OpenAllergenNames moved an unreadable file

	mu      sync.RWMutex
	names   map[string]AllergenName // by key, see allergenKey
	changes uint64                  // see Changes
}

// AllergenName is a name that Allergen doesn't know.
type AllergenName struct {
	Name string `json:"name"` // as the source writes it
	// Where and when it was first seen.
	Source  string    `json:"source"`
	Canteen string    `json:"canteen"`
	Dish    string    `json:"dish"`
	Since   time.Time `json:"since"`
	// As is what it stands for: an allergen's id (its own, NewID, if it is one that the site didn't
	// have), NoAllergen, or "" while nobody decided.
	As string `json:"as,omitempty"`
	// Text is what the page calls it, if it is a new one.
	Text Text `json:"text,omitzero"`
}

// NoAllergen is what a name stands for that the page leaves out.
const NoAllergen = "none"

// The sources choose the names, so there is an end to how many are kept and how long they may be.
const (
	maxAllergenNames = 200
	maxAllergenName  = 100 // bytes
	maxAllergenText  = 40  // characters, of what the page calls a new one
)

var (
	errManyNames  = errors.New("too many names to decide on")
	errLongName   = errors.New("the name is too long to decide on")
	ErrNoSuchName = errors.New("no such name")
	ErrAllergenAs = errors.New("no such allergen")
	ErrNoText     = fmt.Errorf("a new allergen needs a name in English and German, of at most %d characters", maxAllergenText)
)

// allergenKey is what makes two names the same.
func allergenKey(name string) string { return strings.ToLower(CleanText(name)) }

// NewID is the id of the allergen that the name with this key stands for, if it is a new one.
func NewID(key string) string {
	sum := sha256.Sum256([]byte(key))
	return "new-" + hex.EncodeToString(sum[:4])
}

// OpenAllergenNames loads the names from path. Without the file, there are none yet; one that can't
// be read is moved aside (see Moved).
func OpenAllergenNames(path string) (*AllergenNames, error) {
	a := &AllergenNames{path: path, names: map[string]AllergenName{}}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return a, nil
	}
	if err != nil {
		return nil, err
	}
	var saved []AllergenName
	if err := json.Unmarshal(raw, &saved); err != nil {
		a.moved = fmt.Sprintf("%s.broken-%d", path, time.Now().Unix())
		return a, os.Rename(path, a.moved)
	}
	for _, n := range saved {
		if _, known := Allergen(n.Name); !known { // a newer version may know it
			a.names[allergenKey(n.Name)] = n
		}
	}
	return a, nil
}

// Moved is where OpenAllergenNames moved the file because it couldn't be read, or "".
func (a *AllergenNames) Moved() string { return a.moved }

// Note remembers a name that a source used, unless it is known already, and says whether it is new.
// It fails for one that can't be kept.
func (a *AllergenNames) Note(name, source, canteen, dish string, at time.Time) (added bool, err error) {
	if a == nil {
		return true, nil
	}
	key := allergenKey(name)
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, ok := a.names[key]; ok {
		return false, nil
	}
	switch {
	case len(name) > maxAllergenName:
		return false, errLongName
	case len(a.names) >= maxAllergenNames:
		return false, errManyNames
	}
	a.names[key] = AllergenName{Name: CleanText(name), Source: source, Canteen: canteen, Dish: dish, Since: at}
	if err := a.save(); err != nil {
		delete(a.names, key) // noted again at the next refresh
		return false, err
	}
	return true, nil
}

// Decide says what the name with this key stands for: an allergen's id, NoAllergen, or "" to leave
// it open again. NewID(key) makes it a new allergen, which the page calls text.
func (a *AllergenNames) Decide(key, as string, text Text) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	before, ok := a.names[key]
	if !ok {
		return ErrNoSuchName
	}
	n := before
	n.As, n.Text = as, Text{}
	switch {
	case as == NewID(key):
		n.Text = Text{EN: CleanText(text.EN), DE: CleanText(text.DE)}
		for _, t := range []string{n.Text.EN, n.Text.DE} {
			if t == "" || utf8.RuneCountInString(t) > maxAllergenText {
				return ErrNoText
			}
		}
	case as != "" && as != NoAllergen && !a.has(as):
		return ErrAllergenAs
	}
	a.names[key] = n
	if err := a.save(); err != nil {
		a.names[key] = before
		return err
	}
	a.changes++
	return nil
}

// Changes counts the decisions since the names were opened: as long as it stays the same, so does
// what Of and New return.
func (a *AllergenNames) Changes() uint64 {
	if a == nil {
		return 0
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.changes
}

// NamedAllergen is an allergen that isn't one of the 14.
type NamedAllergen struct {
	ID   string
	Text Text
}

// New lists the allergens that came with the names, by their English name.
func (a *AllergenNames) New() []NamedAllergen {
	if a == nil {
		return nil
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.added()
}

// added is New. a.mu must be held.
func (a *AllergenNames) added() []NamedAllergen {
	var out []NamedAllergen
	for key, n := range a.names {
		if id := NewID(key); n.As == id {
			out = append(out, NamedAllergen{id, n.Text})
		}
	}
	slices.SortFunc(out, func(x, y NamedAllergen) int {
		return cmp.Or(cmp.Compare(strings.ToLower(x.Text.EN), strings.ToLower(y.Text.EN)), cmp.Compare(x.ID, y.ID))
	})
	return out
}

// has reports whether there is an allergen with this id. a.mu must be held.
func (a *AllergenNames) has(id string) bool {
	return slices.Contains(Allergens, id) || slices.ContainsFunc(a.added(), func(n NamedAllergen) bool { return n.ID == id })
}

// Of returns the ids of a dish's allergens, in display order (those of New last), and whether it has
// more: names that nobody decided on.
func (a *AllergenNames) Of(d Dish) (ids []string, more bool) {
	if len(d.UnknownAllergens) == 0 {
		return d.Allergens, false
	}
	found := map[string]bool{}
	for _, id := range d.Allergens {
		found[id] = true
	}
	order := Allergens
	if a != nil {
		a.mu.RLock()
		defer a.mu.RUnlock()
		for _, n := range a.added() {
			order = append(slices.Clip(order), n.ID)
		}
	}
	for _, name := range d.UnknownAllergens {
		as, known := Allergen(name) // a dish saved by an older version, which didn't know it
		if !known && a != nil {
			as = a.names[allergenKey(name)].As
		}
		switch {
		case as == NoAllergen:
		case slices.Contains(order, as):
			found[as] = true
		default: // open, or the same as a new one that is open again
			more = true
		}
	}
	for _, id := range order {
		if found[id] {
			ids = append(ids, id)
		}
	}
	return ids, more
}

// NameRow is a name with its key, for the admin page.
type NameRow struct {
	Key string
	AllergenName
	Open bool // nobody decided on it, or what was decided is gone
}

// List returns every name: the open ones first, then the newest first.
func (a *AllergenNames) List() []NameRow {
	if a == nil {
		return nil
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]NameRow, 0, len(a.names))
	for key, n := range a.names {
		row := NameRow{Key: key, AllergenName: n}
		if n.As != NoAllergen && !a.has(n.As) {
			row.As, row.Open = "", true
		}
		out = append(out, row)
	}
	slices.SortFunc(out, func(x, y NameRow) int {
		if x.Open != y.Open {
			if x.Open {
				return -1
			}
			return 1
		}
		return cmp.Or(y.Since.Compare(x.Since), cmp.Compare(x.Key, y.Key))
	})
	return out
}

// save writes the names to their file: a temporary one, synced and renamed, so a crash never leaves
// half of it. a.mu must be held.
func (a *AllergenNames) save() error {
	names := make([]AllergenName, 0, len(a.names))
	for _, key := range slices.Sorted(maps.Keys(a.names)) {
		names = append(names, a.names[key])
	}
	raw, err := json.MarshalIndent(names, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(a.path), 0o755); err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	_, err = f.Write(raw)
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
	return os.Rename(tmp, a.path)
}
