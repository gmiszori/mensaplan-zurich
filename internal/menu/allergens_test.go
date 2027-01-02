package menu

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAllergenNamesDecided(t *testing.T) {
	path := filepath.Join(t.TempDir(), "allergens.json")
	a, err := OpenAllergenNames(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	note := func(name string, want bool) {
		t.Helper()
		if added, err := a.Note(name, "ETH", "polyterrasse", "Omelette", now); added != want || err != nil {
			t.Errorf("Note(%q) = %v, %v, want %v", name, added, err, want)
		}
	}
	note("Hühnerei", true)
	note(" hühnerei ", false) // the same name
	note("Zimt", true)
	note("Cinnamon", true)
	note("Gewürze", true)

	dish := func(names ...string) Dish {
		return Dish{Allergens: []string{"gluten", "milk"}, UnknownAllergens: names}
	}
	check := func(when string, d Dish, want string) {
		t.Helper()
		ids, more := a.Of(d)
		if got := fmt.Sprint(ids, more); got != want {
			t.Errorf("%s: %s, want %s", when, got, want)
		}
	}
	decide := func(key, as string, text Text, want error) {
		t.Helper()
		before := a.Changes()
		if err := a.Decide(key, as, text); !errors.Is(err, want) {
			t.Errorf("Decide(%q, %q): %v, want %v", key, as, err, want)
		}
		if changed := a.Changes() != before; changed != (want == nil) {
			t.Errorf("Decide(%q, %q): changed %v", key, as, changed)
		}
	}
	check("no other name", dish(), "[gluten milk] false")
	check("open", dish("Hühnerei"), "[gluten milk] true")
	check("never noted", dish("Kiwi"), "[gluten milk] true")
	check("known by now", dish("Ei"), "[gluten eggs milk] false")

	// Another word for one of the 14: in its place in the order, and once.
	decide("hühnerei", "eggs", Text{}, nil)
	check("decided", dish("HÜHNEREI", "Ei"), "[gluten eggs milk] false")
	check("one still open", dish("Hühnerei", "Zimt"), "[gluten eggs milk] true")

	// A new one, after the 14, and a second word for it.
	cinnamon := NewID("zimt")
	decide("cinnamon", cinnamon, Text{}, ErrAllergenAs) // isn't there yet
	decide("zimt", cinnamon, Text{EN: "Cinnamon"}, ErrNoText)
	decide("zimt", cinnamon, Text{EN: "Cinnamon", DE: strings.Repeat("ä", 41)}, ErrNoText)
	decide("zimt", cinnamon, Text{EN: " Cinnamon ", DE: "Zimt"}, nil)
	decide("cinnamon", cinnamon, Text{}, nil)
	decide("gewürze", NoAllergen, Text{}, nil)
	decide("kiwi", "eggs", Text{}, ErrNoSuchName)
	decide("gewürze", "kiwi", Text{}, ErrAllergenAs)
	all := dish("Zimt", "Cinnamon", "Hühnerei", "Gewürze")
	check("all decided", all, "[gluten eggs milk "+cinnamon+"] false")
	if got := fmt.Sprint(a.New()); got != "[{"+cinnamon+" {Cinnamon Zimt}}]" {
		t.Errorf("new ones: %s", got)
	}
	if Allergens[len(Allergens)-1] != "molluscs" || len(Allergens) != 14 {
		t.Errorf("the 14 changed: %v", Allergens)
	}

	// Saved, and the same after a restart.
	if a, err = OpenAllergenNames(path); err != nil {
		t.Fatal(err)
	}
	check("after a restart", all, "[gluten eggs milk "+cinnamon+"] false")

	// Taken back: what was the same as it is open again too.
	decide("zimt", "", Text{}, nil)
	check("taken back", all, "[gluten eggs milk] true")
	var open []string
	for _, n := range a.List() {
		if n.Open {
			open = append(open, n.Key)
		}
	}
	if got := strings.Join(open, " "); got != "cinnamon zimt" || a.List()[2].Open {
		t.Errorf("open: %s, want cinnamon and zimt, first in the list", got)
	}
}

// The sources choose the names: neither their number nor their length has no end.
func TestAllergenNamesLimits(t *testing.T) {
	dir := t.TempDir()
	a, _ := OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if _, err := a.Note(strings.Repeat("x", 101), "ETH", "a", "Soup", time.Now()); err == nil {
		t.Error("a name of 101 bytes was noted")
	}
	for i := range maxAllergenNames {
		if _, err := a.Note(fmt.Sprint("name ", i), "ETH", "a", "Soup", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.Note("one more", "ETH", "a", "Soup", time.Now()); err == nil {
		t.Error("more names than there may be")
	}
	if added, err := a.Note("name 7", "ETH", "a", "Soup", time.Now()); added || err != nil {
		t.Errorf("a name noted before: %v, %v", added, err)
	}

	// What can't be saved isn't decided.
	a.path = filepath.Join(dir, "allergens.json", "x") // a file where a folder should be
	if err := a.Decide("name 7", "eggs", Text{}); err == nil || a.Changes() != 0 || a.names["name 7"].As != "" {
		t.Errorf("decided without being saved: %v", err)
	}
}

// An unreadable file is moved aside; without any (nil), every name is open.
func TestAllergenNamesDamaged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "allergens.json")
	if err := os.WriteFile(path, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	a, err := OpenAllergenNames(path)
	if err != nil || a.Moved() == "" || len(a.List()) != 0 {
		t.Fatalf("moved %q, %v", a.Moved(), err)
	}
	if _, err := os.Stat(a.Moved()); err != nil {
		t.Error(err)
	}
	var none *AllergenNames
	if ids, more := none.Of(Dish{Allergens: []string{"milk"}, UnknownAllergens: []string{"Zimt"}}); fmt.Sprint(ids, more) != "[milk] true" || none.Changes() != 0 || none.New() != nil || none.List() != nil {
		t.Errorf("without names: %v %v", ids, more)
	}
}
