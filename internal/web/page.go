package web

import (
	"cmp"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"html"
	"html/template"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"mensaplan/internal/archive"
	"mensaplan/internal/catalog"
	"mensaplan/internal/menu"
	"mensaplan/internal/photos"
)

// This file turns the store's menus into what templates/page.html shows.

// pageData is everything the template shows. It is the same for every visitor: their
// settings are applied in the browser.
type pageData struct {
	Lang    string                                      // pageLang: the language until boot.js knows better
	T       func(key string, args ...any) string        // a text in Lang, for attributes and meta tags
	B       func(key string, args ...any) template.HTML // a text in both languages, see tr
	Version string                                      // appended to CSS and JS links, so browsers fetch new versions
	Launch  []launchImage                               // the images iOS shows while the app starts
	SiteURL string                                      // e.g. "https://mensa.miszori.dev", for link previews

	Date      string // the day shown, YYYY-MM-DD
	Hash      string // changes whenever what the page shows changes; see pageHash
	Menus     string // changes when the menus change, but not with a deploy; see menusHash
	IsToday   bool
	Notice    template.HTML // e.g. "No menus for Saturday 24 October. Showing Monday 26 October."
	Calendar  calendar      // the day picker's weeks; no weeks when there are no menus
	DayLabel  template.HTML // the day shown, short: "Mon 26"
	Meal      string        // "lunch" or "dinner": which one to show first
	Campuses  []option
	Allergens []option
	Canteens  []canteenView
	Idle      []idleView    // the canteens without the lunch or dinner they usually have that weekday, listed after the others
	Updated   template.HTML // when the menus were last refreshed
	JSTexts   string        // every interface text in both languages and every mode, as JSON, for app.js
	Stats     bool          // the page sends anonymous usage reports, see Server.Stats
	Sync      bool          // the page offers sync chains, see Server.Sync
	Preview   preview       // how a link to the page looks in a message
	Release   string        // the running version, e.g. "1.3.1" (see Server.Release)
	Changes   []changeView  // the changelog up to Release, newest first (see changelog.go)
}

// preview is how a link to the page looks when shared in a message or post (Open Graph): the
// site, or with a dish's link, that dish (see dishPreview). Its addresses start at the site's
// root, which the template puts before them.
type preview struct {
	Lang                    string // of its texts
	Title, Description      string
	Path                    string // the page's address
	Image, ImageAlt         string
	ImageWidth, ImageHeight int // 0 when unknown
}

// sitePreview is the link preview of the site itself.
func sitePreview(version string) preview {
	return preview{
		Lang: pageLang, Title: translate(pageLang, "pageTitle"), Description: translate(pageLang, "pageDescription"),
		Path: "/", Image: "/static/og.png?v=" + version, ImageWidth: 1200, ImageHeight: 630,
		ImageAlt: "Mensaplan Zürich: the menus of ETH and UZH canteens in Zurich on one page",
	}
}

// dishID names a dish in a shared link (?dish=...): 8 hex digits of the FNV-1a hash of its
// canteen and names, which share.js works out the same way. The canteen is part of it, as
// several canteens serve dishes of the same name.
func dishID(canteen, nameDE, nameEN string) string {
	h := fnv.New32a()
	h.Write([]byte(canteen + "\n" + nameDE + "\n" + nameEN))
	return fmt.Sprintf("%08x", h.Sum32())
}

// dishPreview is the link preview of the dish a shared link names (id, see dishID) on the
// page's day: its name as the title; canteen, day, meal and price as the description; its
// photo, if it has one. The texts are in lang, the sharer's language ("de", else English).
// It looks in the page's meal first, as the link names the meal too. Without such a dish (the
// menus changed, or the link is to another day now), it is the site's preview.
func (p *pageData) dishPreview(id, lang string) {
	if id == "" {
		return
	}
	if lang != "de" {
		lang = pageLang
	}
	for _, first := range []bool{true, false} {
		for _, c := range p.Canteens {
			for _, m := range c.Meals {
				if (m.Kind == p.Meal) != first {
					continue
				}
				for _, d := range m.Dishes {
					if dishID(c.ID, d.NameDE, d.NameEN) == id {
						p.Preview = dishPreview(p, c, m.Kind, d, id, lang)
						return
					}
				}
			}
		}
	}
}

func dishPreview(p *pageData, c canteenView, meal string, d dishView, id, lang string) preview {
	name := d.NameEN
	if lang == "de" {
		name = d.NameDE
	}
	day, _ := time.Parse(time.DateOnly, p.Date)
	parts := []string{c.Name, longDay(lang, day), translate(lang, meal)}
	if price := d.Prices.Student; price > 0 {
		text := "CHF " + formatPrice(price)
		if d.Per100g {
			text += " " + translate(lang, "per100g")
		}
		parts = append(parts, text)
	}
	q := url.Values{"day": {p.Date}, "meal": {meal}, "dish": {id}}
	if lang == "de" {
		q.Set("lang", "de")
	}
	v := preview{Lang: lang, Title: name, Description: strings.Join(parts, " · "), Path: "/?" + q.Encode(),
		Image: p.Preview.Image, ImageAlt: p.Preview.ImageAlt, ImageWidth: p.Preview.ImageWidth, ImageHeight: p.Preview.ImageHeight}
	if d.Photo != "" {
		v.Image, v.ImageAlt, v.ImageWidth, v.ImageHeight = "/photos/"+d.Photo+photos.LargeSuffix+".jpg", name, photos.LargeWidth, 0
	}
	return v
}

type option struct {
	ID   string
	Name template.HTML
}

type canteenView struct {
	ID, Name, Campus, CampusName, MapURL string
	Address                              string     // for its week (see week.js)
	Order                                int        // position in the catalog
	Hours                                string     // e.g. "11:15-14:00 17:30-19:30", for app.js
	Next                                 string     // its first opening on a later day offered, "2026-12-23 11:15", for app.js; "" for none
	Lat, Lng                             float64    // for app.js to sort by distance
	Meals                                []mealView // lunch, then dinner
}

// idleView is a canteen that serves no lunch or no dinner on the day, though it usually does on
// that weekday (see usualMeals): app.js lists it after the others while that meal is shown (see
// showNotServing). One that never serves a meal on, say, Saturdays isn't listed for it on a
// Saturday: that is no news.
type idleView struct {
	ID, Name, Campus, CampusName, MapURL string
	Address                              string // for its week (see week.js)
	Order                                int    // position in the catalog
	Missing                              string // the meals to list it at: "lunch", "dinner" or "lunch dinner"
}

type mealView struct {
	Kind     string // "lunch" or "dinner"
	From, To string
	Dishes   []dishView
}

type dishView struct {
	NameEN, NameDE    string // for app.js to recognise starred dishes
	Name, Description template.HTML
	DietIcon          template.HTML // see dietIcon; "" when the diet is unknown
	Line              template.HTML // the counter's label, see lineLabel; "" for none
	Diet              string
	Allergens         template.HTML // display names, comma separated
	AllergenIDs       string        // space separated, for app.js to hide dishes
	MoreAllergens     bool          // it has others, which nobody decided yet how to name (see menu.AllergenNames)
	Per100g           bool
	Prices            menu.Prices
	Photo             string
	Order             int // position on the source's menu
	// New: the canteen never served it before (see markNew).
	New bool
	key string // archive.DishKey
	// Nutrition values per 100 g for app.js, see nutrients; "" when the source published
	// none. PortionGrams is the portion's weight and PortionNutrition the values in all of it,
	// both "" when the weight is unknown.
	Nutrition, PortionNutrition, PortionGrams string
}

// buildPage decides which day and meal to show and turns the store's data into pageData.
// lang only picks the language of attributes and meta tags; every visible text is in both.
func (s *Server) buildPage(lang, requested, meal string, now time.Time) pageData {
	today := now.Format(time.DateOnly)
	dates := s.offered(today)

	// Which day: the requested one, else today. A day without menus (today on a weekend, or a
	// link to a holiday or to a day whose menus were taken back) gives way to the next day with
	// menus, or the last one if none comes after it, and a notice says so.
	date := today
	_, err := time.Parse(time.DateOnly, requested)
	unreadable := requested != "" && err != nil // e.g. "?day=foo" or "2026-02-30" in a link
	if err == nil {
		date = requested
	}
	missing := "" // the day asked for (or today), which has no menus
	if len(dates) > 0 && !slices.Contains(dates, date) {
		missing, date = date, dates[len(dates)-1]
		if i := slices.IndexFunc(dates, func(d string) bool { return d > missing }); i >= 0 {
			date = dates[i]
		}
	}
	day, _ := time.ParseInLocation(time.DateOnly, date, s.Zone)

	p := pageData{
		Lang:    lang,
		T:       func(key string, args ...any) string { return translate(lang, key, args...) },
		B:       tr,
		Version: s.version,
		Launch:  s.launch,
		Date:    date, IsToday: date == today,
		DayLabel: dated(both(shortDay("en", day), shortDay("de", day)), both(day.Format(time.DateOnly), "")),
	}
	switch {
	case len(dates) == 0:
		p.Notice = tr("nothingYet")
	case unreadable:
		p.Notice = dated(both(translate("en", "unreadableDay", longDay("en", day)), translate("de", "unreadableDay", longDay("de", day))),
			both(translate("en", "unreadableDay", day.Format(time.DateOnly)), translate("de", "unreadableDay", day.Format(time.DateOnly))))
	case missing != "":
		without, _ := time.ParseInLocation(time.DateOnly, missing, s.Zone)
		p.Notice = dated(both(
			translate("en", "noMenusToday", longDay("en", without), longDay("en", day)),
			translate("de", "noMenusToday", longDay("de", without), longDay("de", day))),
			both(translate("en", "noMenusToday", missing, date), translate("de", "noMenusToday", missing, date)))
	}
	p.Calendar = buildCalendar(dates, date, s.Zone)
	for _, c := range s.Catalog.Campuses {
		p.Campuses = append(p.Campuses, option{ID: c.ID, Name: both(c.Name, c.Name)})
	}
	for _, a := range menu.Allergens {
		p.Allergens = append(p.Allergens, option{ID: a, Name: both(allergenNames["en"][a], allergenNames["de"][a])})
	}
	for _, a := range s.Allergens.New() {
		p.Allergens = append(p.Allergens, option{ID: a.ID, Name: both(a.Text.EN, a.Text.DE)})
	}

	// When each canteen first opens on a day after the one shown: what the label of a canteen
	// closed for the day says (see status.js).
	next := map[string]string{}
	for _, d := range dates { // in order
		if d <= date {
			continue
		}
		for id, m := range s.Store.On(d) {
			if next[id] != "" {
				continue
			}
			for _, meal := range []menu.Meal{m.Lunch, m.Dinner} {
				if meal.From != "" && len(meal.Dishes) > 0 {
					next[id] = d + " " + meal.From
					break
				}
			}
		}
	}

	// One view per canteen, in catalog order; app.js puts the visitor's favourites first.
	seen := s.servedBefore(date)
	usual := s.usualMeals(day)
	menus := s.Store.On(date)
	hasDinner := false
	for i, c := range s.Catalog.Canteens {
		v := s.canteenView(c, menus[c.ID])
		v.Order = i
		v.Next = next[c.ID]
		s.markNew(&v, date, seen)
		var serves, missing []string
		for _, m := range v.Meals {
			if len(m.Dishes) > 0 {
				serves = append(serves, m.Kind)
			} else if u := usual[c.ID]; m.Kind == "lunch" && u.Lunch || m.Kind == "dinner" && u.Dinner {
				missing = append(missing, m.Kind)
			}
		}
		if len(missing) > 0 {
			p.Idle = append(p.Idle, idleView{ID: v.ID, Name: v.Name, Campus: v.Campus, CampusName: v.CampusName,
				MapURL: v.MapURL, Address: v.Address, Order: i, Missing: strings.Join(missing, " ")})
		}
		if len(serves) == 0 {
			continue
		}
		hasDinner = hasDinner || len(v.Meals[1].Dishes) > 0
		p.Canteens = append(p.Canteens, v)
	}

	// The meal asked for (the picker keeps it when switching days); otherwise lunch, except
	// today once every lunch is over (15:00 for one without hours), when dinner is what people
	// are looking for. app.js decides again with the visitor's filters: once the lunches they
	// would see are over (see usualMeal).
	lunchOver := ""
	for _, c := range p.Canteens {
		if lunch := c.Meals[0]; len(lunch.Dishes) > 0 {
			end := "15:00"
			if lunch.To != "" {
				end = strings.Repeat("0", max(0, 5-len(lunch.To))) + lunch.To // "9:30" as "09:30"
			}
			lunchOver = max(lunchOver, end)
		}
	}
	switch {
	case meal == "lunch" || meal == "dinner":
		p.Meal = meal
	case p.IsToday && hasDinner && now.Format("15:04") >= lunchOver:
		p.Meal = "dinner"
	default:
		p.Meal = "lunch"
	}

	// When the menus were last fetched, going by the canteen for which that is the longest ago, and
	// the same in Unix time for the Informatiker mode (null for never). connection.js keeps it
	// current (see showUpdated).
	updated, unix := "", "null"
	if oldest := s.lastFetch(); !oldest.IsZero() {
		updated = oldest.In(s.Zone).Format("02.01.2006 15:04")
		unix = strconv.FormatInt(oldest.Unix(), 10)
	}
	if updated == "" {
		p.Updated = trEach("updated", func(lang string) []any { return []any{texts[lang]["never"], unix} })
	} else {
		p.Updated = tr("updated", updated, unix)
	}

	p.JSTexts = jsTexts()
	p.Stats = s.Stats != nil
	p.Sync = s.Sync != nil
	p.Preview = sitePreview(s.version)
	p.Release = s.Release
	p.Changes = changesUpTo(s.changes, s.Release)
	p.Menus = menusHash(p)
	p.Hash = pageHash(p)
	return p
}

// jsTexts is every interface text in both languages and every mode, as JSON for app.js:
// {"en": {...}, "de": {...}, "modes": {"informatiker": {"en": {...}, "de": {...}}}}. The texts
// never change while the program runs, so it is built once instead of for every page.
var jsTexts = sync.OnceValue(func() string {
	js, _ := json.Marshal(map[string]any{"en": texts["en"], "de": texts["de"], "modes": modeTexts})
	return string(js)
})

// offered lists the days the picker offers: those with menus from today on, as far as the
// refresher fetches (this week and the two after it, see refresh.weeks). sw.js saves all of
// them for offline use (see saveDays in app.js).
func (s *Server) offered(today string) []string {
	var dates []string
	for _, d := range s.Store.Dates() {
		if d >= today {
			dates = append(dates, d)
		}
	}
	return dates
}

// canteenView prepares one canteen's menu in both languages. Every dish is included: app.js
// hides those the visitor's settings filter out and puts starred ones first.
func (s *Server) canteenView(c catalog.Canteen, day menu.Day) canteenView {
	v := canteenView{
		ID: c.ID, Name: c.Name, Campus: c.Campus, CampusName: s.Catalog.CampusName(c.Campus),
		Lat: c.Lat, Lng: c.Lng,
		MapURL:  "https://www.google.com/maps/search/?api=1&query=" + url.QueryEscape(c.Name+", "+c.Address),
		Address: c.Address,
	}
	added := map[string]menu.Text{}
	for _, a := range s.Allergens.New() {
		added[a.ID] = a.Text
	}
	convert := func(kind string, m menu.Meal) mealView {
		out := mealView{Kind: kind, From: m.From, To: m.To}
		for i, d := range m.Dishes {
			var en, de []string
			allergens, more := s.Allergens.Of(d)
			for _, a := range allergens {
				en = append(en, cmp.Or(allergenNames["en"][a], added[a].EN))
				de = append(de, cmp.Or(allergenNames["de"][a], added[a].DE))
			}
			dv := dishView{
				NameEN:        d.Name.In("en"),
				NameDE:        d.Name.In("de"),
				Name:          both(d.Name.In("en"), d.Name.In("de")),
				Description:   both(d.Description.In("en"), d.Description.In("de")),
				Line:          lineLabel(d),
				Diet:          d.Diet,
				DietIcon:      dietIcon(d.Diet),
				Allergens:     both(strings.Join(en, ", "), strings.Join(de, ", ")),
				AllergenIDs:   strings.Join(allergens, " "),
				MoreAllergens: more && len(allergens) > 0,
				Per100g:       d.Per100g,
				Prices:        d.Prices,
				Photo:         photoKey(d.Photo),
				Order:         i,
				key:           archive.DishKey(d),
			}
			if n := d.Nutrition; n != nil {
				dv.Nutrition = nutrients(n.Per100g)
				if n.PortionGrams > 0 {
					dv.PortionGrams = strconv.FormatFloat(math.Round(n.PortionGrams), 'f', -1, 64)
					dv.PortionNutrition = nutrients(n.InPortion())
				}
			}
			out.Dishes = append(out.Dishes, dv)
		}
		return out
	}
	v.Meals = []mealView{convert("lunch", day.Lunch), convert("dinner", day.Dinner)}
	for _, m := range v.Meals {
		if m.From != "" && len(m.Dishes) > 0 {
			v.Hours = strings.TrimSpace(v.Hours + " " + m.From + "-" + m.To)
		}
	}
	return v
}

// photoKey is the name a photo has in /photos/<key>.jpg, or "" for dishes without a photo.
func photoKey(url string) string {
	if url == "" {
		return ""
	}
	return menu.PhotoKey(url)
}

// formatPrice shows 7 as "7.00" and an unknown (zero) price as "–".
func formatPrice(f float64) string {
	if f <= 0 {
		return "–"
	}
	return fmt.Sprintf("%.2f", f)
}

// nutrients writes nutrition values as app.js reads them: the amounts in the order of
// menu.NutrientKeys, separated by spaces, with "-" for one the source didn't publish. Energy is
// in whole kcal, salt in grams with two decimals, the rest in grams with one.
func nutrients(n menu.Nutrients) string {
	parts := make([]string, len(menu.NutrientKeys))
	for i, key := range menu.NutrientKeys {
		v, ok := n[key]
		decimals := 1
		switch key {
		case "energy":
			decimals = 0
		case "salt":
			decimals = 2
		}
		parts[i] = "-"
		if ok {
			parts[i] = strconv.FormatFloat(v, 'f', decimals, 64)
		}
	}
	return strings.Join(parts, " ")
}

// lineLabel is the label of the counter a dish is served at, shown after its name. A label
// the dish's name already contains, such as "Pasta" on "Pasta Arrabbiata", is left out, in
// each language on its own.
func lineLabel(d menu.Dish) template.HTML {
	en, de := d.Line.In("en"), d.Line.In("de")
	if repeats(en, d.Name.In("en")) {
		en = ""
	}
	if repeats(de, d.Name.In("de")) {
		de = ""
	}
	label := func(lang, text string) string {
		if text == "" {
			return ""
		}
		attr := ""
		if lang != "" {
			attr = ` lang="` + lang + `"`
		}
		return `<span class="dish-line"` + attr + `>` + html.EscapeString(text) + `</span>`
	}
	if en == de {
		return template.HTML(label("", en))
	}
	return template.HTML(label("en", en) + label("de", de))
}

// repeats reports whether the words of line appear one after another in name, ignoring case
// and punctuation: "Tagessuppe" repeats in "Tagessuppe: Kürbis", "Hit" does not in "White".
func repeats(line, name string) bool {
	words := func(s string) string {
		return " " + strings.Join(strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		}), " ") + " "
	}
	l := words(line)
	return strings.TrimSpace(l) != "" && strings.Contains(words(name), l)
}

// dietIcon is the diet's icon from the page's sprite, shown before the dish's name. Its name
// is the icon's tooltip and what screen readers say, in each language.
func dietIcon(diet string) template.HTML {
	en, de := dietNames["en"][diet], dietNames["de"][diet]
	if en == "" {
		return ""
	}
	icon := func(lang, name string) string {
		attr := ""
		if lang != "" {
			attr = ` lang="` + lang + `"`
		}
		name = html.EscapeString(name)
		return `<span class="diet-icon"` + attr + ` role="img" aria-label="` + name + `" title="` + name + `">` +
			`<svg aria-hidden="true"><use href="#diet-` + diet + `"/></svg></span>`
	}
	if en == de {
		return template.HTML(icon("", en))
	}
	return template.HTML(icon("en", en) + icon("de", de))
}

// lastFetch is when all the menus were last fetched: the time of the canteen for which that is
// the longest ago, zero if none was.
func (s *Server) lastFetch() time.Time {
	oldest, _ := s.Store.OldestFetch(s.Catalog.Sources())
	return oldest
}

// UsualWeeks is how many weeks back usualMeals looks: far enough to know the usual meals also
// after a short break, but not to go on listing a canteen that closed for the semester.
const UsualWeeks = 4

// usualMeals says which meals each canteen serves on the weekday of day, going by the same
// weekday of the weeks around it: those ahead that the store has, and the last UsualWeeks,
// from the store and the archive (History). The day itself doesn't count.
func (s *Server) usualMeals(day time.Time) map[string]archive.Meals {
	usual := map[string]archive.Meals{}
	add := func(canteen string, m archive.Meals) {
		u := usual[canteen]
		usual[canteen] = archive.Meals{Lunch: u.Lunch || m.Lunch, Dinner: u.Dinner || m.Dinner}
	}
	first, date := day.AddDate(0, 0, -7*UsualWeeks).Format(time.DateOnly), day.Format(time.DateOnly)
	for _, d := range s.Store.Dates() {
		other, err := time.Parse(time.DateOnly, d)
		if err != nil || d < first || d == date || other.Weekday() != day.Weekday() {
			continue
		}
		for id, m := range s.Store.On(d) {
			add(id, archive.Meals{Lunch: len(m.Lunch.Dishes) > 0, Dinner: len(m.Dinner.Dishes) > 0})
		}
	}
	if s.History != nil {
		for week := 1; week <= UsualWeeks; week++ {
			d := day.AddDate(0, 0, -7*week).Format(time.DateOnly)
			for _, c := range s.Catalog.Canteens {
				add(c.ID, s.History.Served(c.ID, d))
			}
		}
	}
	return usual
}

// NewAfter is how long a canteen's menus must be known before its dishes can be marked new:
// long enough for most menus that rotate to have come round once, so a dish that comes back
// isn't called new.
const NewAfter = 8 * 7 // days

// served is what the store's days up to one day tell about each canteen: the first of them
// it has dishes on, and the first it served each dish on (by archive.DishKey).
type served struct {
	since map[string]string
	first map[string]map[string]string
}

// servedBefore looks through the store's days up to date, the past days of this week
// included, for markNew.
func (s *Server) servedBefore(date string) served {
	out := served{since: map[string]string{}, first: map[string]map[string]string{}}
	for _, d := range s.Store.Dates() { // in order: the first seen is the earliest
		if d > date {
			break
		}
		for id, day := range s.Store.On(d) {
			for _, meal := range []menu.Meal{day.Lunch, day.Dinner} {
				for _, dish := range meal.Dishes {
					if out.since[id] == "" {
						out.since[id] = d
					}
					if out.first[id] == nil {
						out.first[id] = map[string]string{}
					}
					if key := archive.DishKey(dish); out.first[id][key] == "" {
						out.first[id][key] = d
					}
				}
			}
		}
	}
	return out
}

// markNew marks the dishes the canteen serves on date for the first time: neither the archive
// (History) nor an earlier day of the store has it serving them. Only once the canteen's menus
// are known for NewAfter days before date; until then, nothing is marked.
func (s *Server) markNew(v *canteenView, date string, seen served) {
	if s.History == nil {
		return
	}
	since := earlier(s.History.Since(v.ID), seen.since[v.ID])
	day, err := time.Parse(time.DateOnly, date)
	if since == "" || err != nil || since > day.AddDate(0, 0, -NewAfter).Format(time.DateOnly) {
		return
	}
	for i := range v.Meals {
		for j := range v.Meals[i].Dishes {
			d := &v.Meals[i].Dishes[j]
			d.New = earlier(s.History.FirstServed(v.ID, d.key), seen.first[v.ID][d.key]) == date
		}
	}
}

// earlier is the earlier of two days, either of which may be "" (unknown).
func earlier(a, b string) string {
	if a == "" || (b != "" && b < a) {
		return b
	}
	return a
}
