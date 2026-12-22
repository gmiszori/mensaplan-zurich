package admin

import (
	"cmp"
	"html/template"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"mensaplan/internal/monitor"
	"mensaplan/internal/stats"
)

// This file is the table of the anonymous usage reports (see package stats).

type usageView struct {
	Day             int    // reports in the last 24 hours: the browsers that used the site
	DayChange       change // against the 24 hours before
	Date            string // yesterday, e.g. "Tue 15.12."
	Yesterday       int    // its reports, from midnight to midnight
	YesterdayChange change // against the day before
	Shares          []shareRow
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

type shareRow struct {
	Key          string // "field=value"
	Name         string // the field's name, e.g. "theme", which the chart beside the table shows
	Label        string // the field's label, e.g. "Theme"
	Field, Value string
	Count        int
	Percent      string
	Meter        template.HTML
	Change       string // the share's change against the day before, e.g. "+2 pts"
	Flat         bool   // no change, shown greyed out
}

// usageFields names the fields of the usage reports, in the order shown. Yes/no fields show
// only the share of "yes".
var usageFields = []struct{ name, label string }{
	{"app", "Opened from the home screen"},
	{"lang", "Language"},
	{"theme", "Theme"},
	{"price", "Price group"},
	{"diet", "Diet filter"},
	{"allergens", "Hides allergens"},
	{"campuses", "Only some campuses"},
	{"favourites", "Starred canteens"},
	{"stars", "Starred dishes"},
	{"near", "Nearest first"},
	{"open", "Open now only"},
	{"budget", "Budget limit"},
	{"search", "Search bar"},
	{"openAll", "Expanded dishes"},
	{"noFooter", "Footer removed"},
	{"informatiker", "Informatiker mode"},
	{"protein", "Protein per franc"},
	{"hideNutrition", "Nutrition hidden"},
	{"news", "Told about new features"},
	{"weeks", "Opened a canteen's week"},
	{"shares", "Shared a dish"},
	{"sharedOpens", "Opened a shared dish"},
	{"upcomingOpens", "Opened a dish of the coming days"},
	{"starsAdded", "Starred a dish"},
	{"offline", "Went offline"},
	{"errors", "Script errors"},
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

// shownValues are the values of a field that the table shows: all but "no".
func shownValues(field string) []string {
	values := stats.Fields[field]
	if slices.Equal(values, []string{"yes", "no"}) {
		return []string{"yes"}
	}
	return values
}

// usage builds the number of browsers, and the table of what share of yesterday's usage
// reports had each value and how that changed against the day before. One day only: a browser
// reports once a day, so over several days it would count several times.
func (p *Page) usage(snap monitor.Snapshot, now time.Time) usageView {
	day := now.AddDate(0, 0, -1)
	yesterday := snap.Days[day.Format(time.DateOnly)].Usage
	before := snap.Days[now.AddDate(0, 0, -2).Format(time.DateOnly)].Usage
	v := usageView{
		Date:            day.Format("Mon 02.01."),
		Yesterday:       yesterday["reports"],
		YesterdayChange: changed(yesterday["reports"], before["reports"]),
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
	for _, f := range usageFields {
		reports, reportsBefore := reportsWith(yesterday, f.name), reportsWith(before, f.name)
		for i, value := range shownValues(f.name) {
			n := yesterday[f.name+"="+value]
			share := 0.0
			if reports > 0 {
				share = float64(n) / float64(reports)
			}
			row := shareRow{Key: f.name + "=" + value, Name: f.name, Label: f.label, Value: value, Count: n, Percent: strconv.FormatFloat(share*100, 'f', 0, 64) + "%", Meter: Meter(share)}
			if reports > 0 && reportsBefore > 0 {
				then := float64(before[f.name+"="+value]) / float64(reportsBefore)
				points := math.Round((share - then) * 100)
				row.Change, row.Flat = signed(points)+" pts", points == 0
			}
			if i == 0 {
				row.Field = f.label
			}
			if value == "yes" {
				row.Value = ""
			}
			v.Shares = append(v.Shares, row)
		}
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
