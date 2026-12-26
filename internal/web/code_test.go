package web

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"mensaplan/internal/catalog"
	"mensaplan/internal/script"
)

// app.js is its parts without comments, joined as before, with APP_PARTS as its third line;
// each part starts at the line APP_PARTS gives, so a place names the line browsers ran.
func TestAppCode(t *testing.T) {
	app := appCode()
	lines := strings.Split(string(app.js), "\n")
	if !strings.HasPrefix(lines[2], "const APP_PARTS = [['base',") {
		t.Fatalf("third line %q", lines[2])
	}
	without := slices.Delete(slices.Clone(lines), 2, 3)
	joined := slices.Concat([]byte("(() => {\n'use strict';\n\n"), script.Join(files, "app", appParts), []byte("})();\n"))
	if want := string(withoutComments("app.js", joined)); strings.Join(without, "\n") != want {
		t.Error("app.js isn't its parts joined, without comments")
	}
	for _, p := range app.parts {
		for i, code := range p.lines {
			if lines[p.start-1+i] != code {
				t.Fatalf("%s:%d is %q in app.js, want %q", p.name, i+1, lines[p.start-1+i], code)
			}
		}
	}
	last := app.parts[len(app.parts)-1]
	for at, want := range map[string]bool{"base:1": true, "filter:3": true, last.name + ":" + strconv.Itoa(len(last.lines)): true,
		"base:0": false, "nothing:1": false, "base": false, "base:x": false, last.name + ":" + strconv.Itoa(len(last.lines)+1): false} {
		if ErrorPlace(at) != want {
			t.Errorf("ErrorPlace(%q) = %v", at, !want)
		}
	}
	code := slices.IndexFunc(app.parts[0].lines, func(l string) bool { return strings.TrimSpace(l) != "" }) + 1
	if got := CodeLine("base:" + strconv.Itoa(code)); got == "" || got != strings.TrimSpace(app.parts[0].lines[code-1]) || CodeLine("nothing:1") != "" {
		t.Errorf("CodeLine %q", got)
	}
}

// The canteens the search knows by other names (PLACES in words.js) are all in the catalog, and
// every canteen of ETH and UZH is found by its university.
func TestSearchPlaces(t *testing.T) {
	words, err := files.ReadFile("app/words.js")
	if err != nil {
		t.Fatal(err)
	}
	_, list, _ := strings.Cut(string(words), "const PLACES = [")
	list, _, _ = strings.Cut(list, "];")
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{}
	for _, c := range cat.Canteens {
		known[c.ID] = false
	}
	places := regexp.MustCompile(`'([^|']+)\| ([^']+)'`).FindAllStringSubmatch(list, -1)
	if len(places) < 10 {
		t.Fatalf("%d places read", len(places))
	}
	for _, place := range places {
		for _, id := range strings.Fields(place[2]) {
			if _, ok := known[id]; !ok {
				t.Errorf("%s: no canteen %q", place[1], id)
			}
			if strings.HasPrefix(place[1], "eth ") || strings.HasPrefix(place[1], "uzh ") {
				known[id] = true
			}
		}
	}
	others := []string{"molki", "bistro-tonino", "phzh", "sihlhof"}
	for id, found := range known {
		if !found && !slices.Contains(others, id) {
			t.Errorf("%s is found by neither eth nor uzh", id)
		}
	}
}
