package admin

import (
	"cmp"
	"fmt"
	"html/template"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"mensaplan/internal/monitor"
	"mensaplan/internal/stats"
)

// This file is the list of the features the anonymous usage reports tell of (see package stats).

type usageView struct {
	Day             int    // reports in the last 24 hours: the browsers that used the site
	DayChange       change // against the 24 hours before
	Date            string // yesterday, e.g. "Tue 15.12."
	Yesterday       int    // its reports, from midnight to midnight
	YesterdayChange change // against the same weekday a week before
	Groups          []featureGroup
	Errors          []errorRow // where browsers' script errors happened, most browsers first
	ErrorDays       int        // the days Errors covers
}

// errorRow is a place in the site's script where errors happened, as the usage reports tell:
// how many browsers had their last error of the day there.
type errorRow struct {
	Place     string // "<part>:<line>", or "other": a place of another version
	Code      string // the code at it, in the running version
	Yesterday int
	Week      int // in the last ErrorDays days, yesterday included
}

// change is how a number changed, in percent. Both are "" without anything to compare with.
type change struct {
	Text  string // e.g. "+8%"
	Class string // "up", "down", or "" for no change
}

type featureGroup struct {
	Title    string
	Features []featureRow
}

// featureRow is a field of the usage reports: a choice, with the share of each value, or
// something a browser has, did or doesn't, with the share of those that do.
type featureRow struct {
	Name, Label string // the field, e.g. "theme", and what it is called on the page
	Kind        string // "choice", "yes" (yes or no) or "amount" (how many)
	Values      []featureValue
	Percent     string        // the share of the browsers that have it; "" for a choice
	Change      string        // that share's change against the day before, e.g. "+2"
	Flat        bool          // no change, shown greyed out
	Bar         template.HTML // the shares, as parts of a bar
	Title       string        // all values with their shares, counts and changes
}

type featureValue struct {
	Value   string
	Count   int
	Percent string
	Change  string // in percentage points, e.g. "+2 pts"
}

type usageField struct{ name, label string }

// usageFields names the fields of the usage reports, in the order shown.
var usageFields = []struct {
	title  string
	fields []usageField
}{
	{"Choices", []usageField{
		{"lang", "Language"},
		{"theme", "Theme"},
		{"price", "Price group"},
		{"diet", "Diet filter"},
	}},
	{"Has or uses", []usageField{
		{"app", "Opened from the home screen"},
		{"favourites", "Starred canteens"},
		{"stars", "Starred dishes"},
		{"campuses", "Only some campuses"},
		{"near", "Nearest first"},
		{"open", "Open now only"},
		{"search", "Search bar"},
		{"allergens", "Hides allergens"},
		{"budget", "Budget limit"},
		{"protein", "Protein per franc"},
		{"openAll", "Expanded dishes"},
		{"hideNutrition", "Nutrition hidden"},
		{"noFooter", "Footer removed"},
		{"informatiker", "Informatiker mode"},
		{"news", "Told about new features"},
	}},
	{"Did since the last report", []usageField{
		{"weeks", "Opened a canteen's week"},
		{"upcomingOpens", "Opened a coming dish"},
		{"starsAdded", "Starred a dish"},
		{"shares", "Shared a dish"},
		{"sharedOpens", "Opened a shared dish"},
		{"offline", "Went offline"},
		{"errors", "Script errors"},
	}},
}

// errorDays is how many days the table of errors covers.
const errorDays = 7

// reportsWith is how many of a day's reports had the field: all of them, but for fields newer
// reports brought (stats.Since), which older pages don't send.
func reportsWith(usage map[string]int, field string) int {
	if stats.Since[field] == 0 {
		return usage["reports"]
	}
	n := 0
	for _, value := range stats.Fields[field] {
		n += usage[field+"="+value]
	}
	return n
}

// fieldKind says how a field is shown (see featureRow).
func fieldKind(values []string) string {
	switch {
	case slices.Equal(values, []string{"yes", "no"}):
		return "yes"
	case values[0] == "0":
		return "amount"
	}
	return "choice"
}

// percent writes a share: "25%", and "<1%" rather than "0%" for a few.
func percent(n, of int) string {
	if of == 0 {
		return "0%"
	}
	share := float64(n) / float64(of) * 100
	if n > 0 && share < 1 {
		return "<1%"
	}
	return strconv.FormatFloat(share, 'f', 0, 64) + "%"
}

// points is how a share changed, in percentage points; ok is false without anything to compare.
func points(n, of, before, ofBefore int) (v float64, ok bool) {
	if of == 0 || ofBefore == 0 {
		return 0, false
	}
	return math.Round((float64(n)/float64(of) - float64(before)/float64(ofBefore)) * 100), true
}

// feature builds the row of a field from yesterday's reports and those of the day before.
func feature(f usageField, yesterday, before map[string]int) featureRow {
	values := stats.Fields[f.name]
	row := featureRow{Name: f.name, Label: f.label, Kind: fieldKind(values)}
	reports, reportsBefore := reportsWith(yesterday, f.name), reportsWith(before, f.name)
	var has, hadBefore int
	var shares []float64
	var title []string
	for _, value := range values {
		n, then := yesterday[f.name+"="+value], before[f.name+"="+value]
		v := featureValue{Value: value, Count: n, Percent: percent(n, reports)}
		text := fmt.Sprintf("%s: %s, %d", value, v.Percent, n)
		if p, ok := points(n, reports, then, reportsBefore); ok {
			v.Change = signed(p) + " pts"
			text += " (" + v.Change + ")"
		}
		row.Values = append(row.Values, v)
		title = append(title, text)
		if row.Kind != "choice" && (value == "no" || value == "0") {
			continue // the rest of the bar
		}
		has += n
		hadBefore += then
		share := 0.0
		if reports > 0 {
			share = float64(n) / float64(reports)
		}
		shares = append(shares, share)
	}
	if row.Kind != "choice" {
		row.Percent = percent(has, reports)
		if p, ok := points(has, reports, hadBefore, reportsBefore); ok {
			row.Change, row.Flat = signed(p), p == 0
		}
	}
	row.Bar, row.Title = Bar(row.Kind, shares), strings.Join(title, "\n")
	return row
}

// usage builds the number of browsers, and what share of yesterday's usage reports had each
// value and how that changed against the day before. One day only: a browser
// reports once a day, so over several days it would count several times.
func (p *Page) usage(snap monitor.Snapshot, now time.Time) usageView {
	day := now.AddDate(0, 0, -1)
	yesterday := snap.Days[day.Format(time.DateOnly)].Usage
	before := snap.Days[now.AddDate(0, 0, -2).Format(time.DateOnly)].Usage
	v := usageView{
		Date:            day.Format("Mon 02.01."),
		Yesterday:       yesterday["reports"],
		YesterdayChange: changed(yesterday["reports"], snap.Days[now.AddDate(0, 0, -8).Format(time.DateOnly)].Usage["reports"]),
	}
	// The last 24 hours against the 24 before, by the 10 minutes the reports arrived in.
	slot := now.Truncate(10 * time.Minute)
	var before24 int
	for i := range 2 * 144 {
		t := slot.Add(-time.Duration(i) * 10 * time.Minute)
		n := snap.Days[t.Format(time.DateOnly)].Usage["at="+t.Format("15:04")]
		if i < 144 {
			v.Day += n
		} else {
			before24 += n
		}
	}
	v.DayChange = changed(v.Day, before24)
	for _, g := range usageFields {
		group := featureGroup{Title: g.title}
		for _, f := range g.fields {
			group.Features = append(group.Features, feature(f, yesterday, before))
		}
		v.Groups = append(v.Groups, group)
	}

	// The places of errors, over the last days.
	places := map[string]*errorRow{}
	v.ErrorDays = errorDays
	for i := range errorDays {
		for key, n := range snap.Days[now.AddDate(0, 0, -1-i).Format(time.DateOnly)].Usage {
			place, ok := strings.CutPrefix(key, stats.ErrorField+"=")
			if !ok || place == "" {
				continue
			}
			row := places[place]
			if row == nil {
				row = &errorRow{Place: place}
				if p.CodeLine != nil {
					row.Code = p.CodeLine(place)
				}
				places[place] = row
			}
			row.Week += n
			if i == 0 {
				row.Yesterday += n
			}
		}
	}
	for _, row := range places {
		v.Errors = append(v.Errors, *row)
	}
	slices.SortFunc(v.Errors, func(a, b errorRow) int {
		return cmp.Or(b.Yesterday-a.Yesterday, b.Week-a.Week, strings.Compare(a.Place, b.Place))
	})
	return v
}
