package web

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
	"strconv"
	"strings"
	"time"
)

// The changelog: what each release brought, newest first, in changelog.json. The settings list
// every release up to the running one, and after an update the page shows the new features of
// the releases since the visitor's last visit in a window (see news.js). Entries for a release
// still to come (above Server.Release) wait in the file until VERSION reaches them.
//
// Features are what is new for visitors; fixes are everything else: bug fixes, small changes.
// The window after an update shows only the features marked as highlights: those a visitor
// wouldn't notice on their own, like a gesture or a setting (a calendar reaching further
// ahead shows itself). Every entry has an English and a German text.

//go:embed changelog.json
var changelogJSON []byte

// release is one version's entry in changelog.json.
type release struct {
	Version  string      `json:"version"` // e.g. "1.3.1"
	Date     string      `json:"date"`    // YYYY-MM-DD
	Features []entryText `json:"features"`
	Fixes    []entryText `json:"fixes"`
}

type entryText struct {
	EN        string `json:"en"`
	DE        string `json:"de"`
	Highlight bool   `json:"highlight,omitempty"` // features only: told in the window after an update
}

// changeView is a release as the settings show it.
type changeView struct {
	Version  string
	Date     template.HTML // "22 December 2026"
	Features []featureView
	Fixes    []template.HTML
}

// featureView is a feature as the settings list it.
type featureView struct {
	Text      template.HTML
	Highlight bool
}

// readChangelog parses changelog.json, which a test keeps valid.
func readChangelog(data []byte) ([]release, error) {
	var releases []release
	if err := json.Unmarshal(data, &releases); err != nil {
		return nil, fmt.Errorf("changelog.json: %w", err)
	}
	return releases, nil
}

// parseVersion reads "1.3.1" as [1 3 1].
func parseVersion(v string) ([3]int, bool) {
	var out [3]int
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// compareVersions is -1, 0 or 1 as a is before, the same as or after b. Both must parse.
func compareVersions(a, b string) int {
	va, _ := parseVersion(a)
	vb, _ := parseVersion(b)
	for i := range va {
		if va[i] != vb[i] {
			if va[i] < vb[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

// changesUpTo lists the releases up to current, newest first, as the settings show them. A
// current version that doesn't parse (a development build) lists none.
func changesUpTo(releases []release, current string) []changeView {
	if _, ok := parseVersion(current); !ok {
		return nil
	}
	var views []changeView
	for _, r := range releases {
		if compareVersions(r.Version, current) > 0 {
			continue
		}
		v := changeView{Version: r.Version}
		if d, err := time.Parse(time.DateOnly, r.Date); err == nil {
			v.Date = both(fmt.Sprintf("%d %s %d", d.Day(), months["en"][d.Month()-1], d.Year()),
				fmt.Sprintf("%d. %s %d", d.Day(), months["de"][d.Month()-1], d.Year()))
		}
		for _, f := range r.Features {
			v.Features = append(v.Features, featureView{Text: both(f.EN, f.DE), Highlight: f.Highlight})
		}
		for _, f := range r.Fixes {
			v.Fixes = append(v.Fixes, both(f.EN, f.DE))
		}
		views = append(views, v)
	}
	return views
}
