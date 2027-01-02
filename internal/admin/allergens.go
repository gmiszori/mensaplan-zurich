package admin

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"mensaplan/internal/menu"
)

// This file is the list of the allergen names that the site doesn't know by itself (see
// menu.AllergenNames), under Menus. Each has a small form, sent to /admin/allergen, to say what the
// name stands for. Until then, visitors see only that the dish has more allergens.

// allergenRow is a name, with its form.
type allergenRow struct {
	Key, Name string
	Where     string // where it was first seen: the source, canteen and dish
	Since     string
	Open      bool // nobody decided yet
	Same      []allergenChoice
	New       allergenChoice
	None      allergenChoice
	// What the page calls it, or a suggestion.
	EN, DE string
}

// allergenChoice is something that a name can stand for.
type allergenChoice struct {
	Value, Label string
	Chosen       bool
}

// allergens lists the names, those to decide first, and says how many these are.
func (p *Page) allergens(now time.Time) (rows []allergenRow, open int) {
	added := p.Allergens.New()
	for _, n := range p.Allergens.List() {
		own := menu.NewID(n.Key)
		choice := func(value, label string) allergenChoice { return allergenChoice{value, label, n.As == value} }
		row := allergenRow{
			Key: n.Key, Name: n.Name, Open: n.Open,
			Where: n.Source + ", " + p.canteenName(n.Canteen) + ": " + n.Dish,
			Since: when(n.Since.In(p.Zone), now),
			New:   choice(own, "A new allergen"), None: choice(menu.NoAllergen, "Not an allergen: leave it out"),
			EN: n.Text.EN, DE: n.Text.DE,
		}
		for _, id := range menu.Allergens {
			row.Same = append(row.Same, choice(id, strings.ToUpper(id[:1])+id[1:]))
		}
		for _, a := range added {
			if a.ID != own {
				row.Same = append(row.Same, choice(a.ID, a.Text.EN))
			}
		}
		if n.Text == (menu.Text{}) {
			row.EN, row.DE = n.Name, n.Name
		}
		if n.Name == "" {
			row.Name = "(no name)"
		}
		if n.Open {
			open++
		}
		rows = append(rows, row)
	}
	return rows, open
}

// decideAllergen says what a name stands for.
func (p *Page) decideAllergen(w http.ResponseWriter, r *http.Request) {
	if p.Allergens == nil {
		http.Error(w, "no allergens here", http.StatusNotFound)
		return
	}
	key, as := r.FormValue("name"), r.FormValue("as")
	err := p.Allergens.Decide(key, as, menu.Text{EN: r.FormValue("en"), DE: r.FormValue("de")})
	switch {
	case err == nil:
		p.Log.Info("allergen name decided", "name", key, "as", as)
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, menu.ErrNoSuchName), errors.Is(err, menu.ErrAllergenAs), errors.Is(err, menu.ErrNoText):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		p.Log.Error("saving what an allergen name stands for failed", "err", err)
		http.Error(w, "could not be saved", http.StatusInternalServerError)
	}
}
