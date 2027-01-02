package menu

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
)

// Allergens are the 14 allergens EU law requires canteens to declare, in display order.
// Sources name them differently; Allergen maps their names to these ids.
var Allergens = []string{
	"gluten", "crustaceans", "eggs", "fish", "peanuts", "soy", "milk",
	"nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs",
}

// allergenAliases maps source spellings (ETH in English/German, FOOD2050 ids) to our ids. The law
// has canteens name the cereal and the nut, so the names of these are here too.
var allergenAliases = map[string]string{
	"gluten wheat": "gluten", "cerealscontaininggluten": "gluten", "cereals containing gluten": "gluten", "glutenhaltiges getreide": "gluten",
	"wheat": "gluten", "spelt": "gluten", "rye": "gluten", "barley": "gluten", "oat": "gluten", "oats": "gluten", "kamut": "gluten",
	"weizen": "gluten", "dinkel": "gluten", "roggen": "gluten", "gerste": "gluten", "hafer": "gluten",
	"milk, lactose": "milk", "milch, laktose": "milk", "milch": "milk", "lactose": "milk", "laktose": "milk",
	"soya": "soy", "soybean": "soy", "soybeans": "soy", "soja": "soy", "sojabohne": "soy", "sojabohnen": "soy",
	"egg": "eggs", "ei": "eggs", "eier": "eggs",
	"fisch": "fish", "fische": "fish",
	"crustacean": "crustaceans", "krebstier": "crustaceans", "krebstiere": "crustaceans",
	"mollusc": "molluscs", "mollusk": "molluscs", "mollusks": "molluscs", "weichtier": "molluscs", "weichtiere": "molluscs",
	"peanut": "peanuts", "erdnuss": "peanuts", "erdnüsse": "peanuts",
	"nut": "nuts", "treenut": "nuts", "treenuts": "nuts", "tree nut": "nuts", "tree nuts": "nuts",
	"nuss": "nuts", "nüsse": "nuts", "schalenfrucht": "nuts", "schalenfrüchte": "nuts", "hartschalenobst": "nuts",
	"almond": "nuts", "almonds": "nuts", "mandel": "nuts", "mandeln": "nuts",
	"hazel": "nuts", "hazelnut": "nuts", "hazelnuts": "nuts", "haselnuss": "nuts", "haselnüsse": "nuts",
	"walnut": "nuts", "walnuts": "nuts", "walnuss": "nuts", "walnüsse": "nuts", "baumnuss": "nuts", "baumnüsse": "nuts",
	"cashew": "nuts", "cashews": "nuts", "cashewnuss": "nuts", "cashewnüsse": "nuts",
	"pecan": "nuts", "pecans": "nuts", "pekannuss": "nuts", "pekannüsse": "nuts",
	"brazilnut": "nuts", "brazil nut": "nuts", "brazil nuts": "nuts", "paranuss": "nuts", "paranüsse": "nuts",
	"pistachio": "nuts", "pistachios": "nuts", "pistazie": "nuts", "pistazien": "nuts",
	"macadamia": "nuts", "macadamias": "nuts", "macadamianuss": "nuts", "macadamianüsse": "nuts", "queenslandnut": "nuts",
	"sellerie": "celery",
	"senf":     "mustard",
	"sesam":    "sesame",
	"sulphite": "sulphites", "sulfites": "sulphites", "sulfite": "sulphites", "sulphur dioxide": "sulphites", "schwefeldioxid": "sulphites",
	"sulphur dioxide and sulphites": "sulphites", "sulfur dioxide and sulfites": "sulphites", "schwefeldioxid und sulfite": "sulphites",
	"lupins": "lupin", "lupine": "lupin", "lupines": "lupin", "lupinen": "lupin",
}

// ignoredAllergens are names that are left out on purpose: not one of the 14.
var ignoredAllergens = map[string]bool{"histamine": true, "histamin": true}

// Allergen turns a source's allergen name into one of our ids. ok is false for names that
// are not one of the 14 (e.g. "histamine"), which we ignore.
func Allergen(name string) (id string, ok bool) {
	key := strings.ToLower(strings.TrimSpace(name))
	if alias, found := allergenAliases[key]; found {
		return alias, true
	}
	if slices.Contains(Allergens, key) {
		return key, true
	}
	return "", false
}

// AllergenSet converts source names to our ids, without duplicates, in display order.
func AllergenSet(names []string) []string {
	found := map[string]bool{}
	for _, n := range names {
		if id, ok := Allergen(n); ok {
			found[id] = true
		}
	}
	var out []string
	for _, a := range Allergens {
		if found[a] {
			out = append(out, a)
		}
	}
	return out
}

// UnknownAllergens lists the names that are neither one of the 14 allergens nor left out on
// purpose. A dish that has one contains something the page can't name until the operator decides what
// it is (see AllergenNames).
func UnknownAllergens(names []string) []string {
	var out []string
	for _, n := range names {
		if _, ok := Allergen(n); !ok && !ignoredAllergens[strings.ToLower(strings.TrimSpace(n))] {
			out = append(out, n)
		}
	}
	return out
}

// CleanText collapses runs of whitespace and trims the ends.
func CleanText(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

// dinnerSuffix is how sources mark a counter's evening service: "STREET ABEND",
// "garden am Abend". Dishes already show under dinner, so the suffix says nothing more.
var dinnerSuffix = regexp.MustCompile(`(?i)\s+(am\s+)?abend$`)

// LineName tidies the name of the counter a dish is served at: whitespace collapsed and the
// dinner suffix dropped. The case is left as the source wrote it; the page shows it in capitals.
func LineName(s string) string {
	return dinnerSuffix.ReplaceAllString(CleanText(s), "")
}

// Closed reports whether a dish's name only says that the canteen is closed: some canteens list
// "Geschlossen" as the one dish of a holiday, with a price and a photo.
func Closed(name string) bool {
	name = strings.ToLower(strings.Trim(CleanText(name), " .!-–*"))
	return name == "geschlossen" || name == "closed"
}

// perWeight finds a price for 100 g in a text ("pro 100 gr.", "per 100g"), and weightName in the name
// of a counter ("Hot & Cold 100g"). A weight alone in a dish's text may be an ingredient's.
var (
	perWeight  = regexp.MustCompile(`(?i)(\b(pro|per|je)\s*|/\s*)100\s*(g|gr|gramm?|grams)\b`)
	weightName = regexp.MustCompile(`(?i)\b100\s*(g|gr|gramm?|grams)\b`)
)

// SoldByWeight reports whether a dish's texts say that its price is for 100 g. Some canteens say so
// only there, and in one language only, not where the source has a field for it.
func SoldByWeight(d Dish) bool {
	for _, t := range []string{d.Name.EN, d.Name.DE, d.Description.EN, d.Description.DE} {
		if perWeight.MatchString(t) {
			return true
		}
	}
	return weightName.MatchString(d.Line.EN) || weightName.MatchString(d.Line.DE)
}

// smallWords stay lowercase inside a title, e.g. "Pasta with Red Pesto".
var smallWords = map[string]bool{
	"a": true, "an": true, "and": true, "at": true, "for": true, "in": true, "of": true, "on": true,
	"or": true, "the": true, "to": true, "with": true, "mit": true, "und": true,
	"am": true, "im": true, "vom": true, "von": true, "zu": true, "auf": true, "nach": true, "aus": true,
	"de": true, "di": true, "al": true, "alla": true, "la": true, "le": true,
}

// TidyName fixes dish names that sources publish in ALL CAPS ("PASTA WITH RED PESTO" becomes
// "Pasta with Red Pesto"). Names with normal casing are left alone.
func TidyName(s string) string {
	s = CleanText(s)
	if !shouting(s) {
		return s
	}
	words := strings.Fields(strings.ToLower(s))
	for i, w := range words {
		if i > 0 && smallWords[w] {
			continue
		}
		words[i] = capitalize(w)
	}
	return strings.Join(words, " ")
}

// shouting reports whether a string has letters and none of them are lowercase.
func shouting(s string) bool {
	letters := 0
	for _, r := range s {
		if unicode.IsLower(r) {
			return false
		}
		if unicode.IsLetter(r) {
			letters++
		}
	}
	return letters > 1
}

// capitalize uppercases the first letter, and the letter after a hyphen ("Chili-Sin-Carne").
func capitalize(w string) string {
	r := []rune(w)
	for i := range r {
		if i == 0 || r[i-1] == '-' || r[i-1] == '(' {
			r[i] = unicode.ToUpper(r[i])
		}
	}
	return string(r)
}
