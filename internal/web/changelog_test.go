package web

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestChangelog keeps changelog.json valid: every release has a version, a date and texts in
// both languages, the newest comes first, and the newest is the version in VERSION or the one
// still to come after it (whose entries wait until VERSION reaches it).
func TestChangelog(t *testing.T) {
	releases, err := readChangelog(changelogJSON)
	if err != nil {
		t.Fatal(err)
	}
	if len(releases) == 0 {
		t.Fatal("changelog.json lists no release")
	}
	data, err := os.ReadFile("../../VERSION")
	if err != nil {
		t.Fatal(err)
	}
	current := strings.TrimSpace(string(data))
	if compareVersions(releases[0].Version, current) < 0 {
		t.Errorf("the newest release in changelog.json, %s, is older than VERSION, %s", releases[0].Version, current)
	}
	for i, r := range releases {
		if _, ok := parseVersion(r.Version); !ok {
			t.Errorf("release %d: version %q isn't like 1.2.3", i, r.Version)
			continue
		}
		if _, err := time.Parse(time.DateOnly, r.Date); err != nil {
			t.Errorf("%s: date %q isn't YYYY-MM-DD", r.Version, r.Date)
		}
		if i > 0 && compareVersions(r.Version, releases[i-1].Version) >= 0 {
			t.Errorf("%s comes after %s: the newest release goes first", r.Version, releases[i-1].Version)
		}
		// The settings show the small updates under the big release, and only that has a title.
		big := r.Version[:strings.LastIndex(r.Version, ".")] + ".0"
		if !slices.ContainsFunc(releases, func(other release) bool { return other.Version == big }) {
			t.Errorf("%s: no entry for %s, which it belongs to", r.Version, big)
		}
		if hasTitle := r.Title.EN != "" && r.Title.DE != ""; hasTitle != (r.Version == big) {
			t.Errorf("%s: title %+v; a big release (x.y.0) needs one in English and German, the others show none", r.Version, r.Title)
		}
		if len(r.Features)+len(r.Fixes) == 0 {
			t.Errorf("%s lists no change", r.Version)
		}
		for _, e := range r.Fixes {
			if e.Highlight {
				t.Errorf("%s: a fix marked as a highlight, which only features can be: %s", r.Version, e.EN)
			}
		}
		for _, e := range append(append([]entryText{}, r.Features...), r.Fixes...) {
			if strings.TrimSpace(e.EN) == "" || strings.TrimSpace(e.DE) == "" {
				t.Errorf("%s: an entry without its English or German text: %+v", r.Version, e)
			}
		}
	}
}

func TestChangesUpTo(t *testing.T) {
	releases := []release{
		{Version: "1.10.0", Date: "2027-02-01", Title: entryText{EN: "Big", DE: "Gross"}, Features: []entryText{{EN: "Ten", DE: "Zehn"}}},
		{Version: "1.9.3", Date: "2027-01-06", Fixes: []entryText{{EN: "Fix", DE: "Fix"}}},
		{Version: "1.9.2", Date: "2027-01-05", Fixes: []entryText{{EN: "Fix", DE: "Fix"}}},
		{Version: "1.9.1", Date: "2026-12-22", Features: []entryText{{EN: "One", DE: "Eins", Highlight: true}}},
	}
	versions := func(views []changeView) (out []string) {
		for _, v := range views {
			name := v.Name + "=" + v.Version
			for _, small := range v.Small {
				name += "+" + small.Version
				if len(small.Small) > 0 {
					t.Errorf("%s has small updates of its own", small.Version)
				}
			}
			out = append(out, name)
		}
		return out
	}
	for current, want := range map[string]string{
		"1.9.2":  "1.9=1.9.1+1.9.2", // 1.10.0 is still to come, and 10 > 9
		"1.10.0": "1.10=1.10.0 1.9=1.9.1+1.9.3+1.9.2",
		"1.9.0":  "",
		"test":   "", // a development build
	} {
		if got := strings.Join(versions(changesUpTo(releases, current)), " "); got != want {
			t.Errorf("up to %s: %q, want %q", current, got, want)
		}
	}
	views := changesUpTo(releases, "1.9.2")
	if got := string(views[0].Date); got != `<span lang="en">22 December 2026</span><span lang="de">22. Dezember 2026</span>` {
		t.Errorf("date: %s", got)
	}
	if got := views[0].Features[0]; string(got.Text) != `<span lang="en">One</span><span lang="de">Eins</span>` || !got.Highlight {
		t.Errorf("feature: %+v", got)
	}
	if views[0].Title != "" || string(changesUpTo(releases, "1.10.0")[0].Title) != `<span lang="en">Big</span><span lang="de">Gross</span>` {
		t.Errorf("titles: %q", views[0].Title)
	}
}
