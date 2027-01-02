package web

import (
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"mensaplan/internal/script"
)

// appParts are the parts of app.js, the files in app/, in the order they are joined (see
// script.Join). base comes first, as all others use it, and start near the end: it sets the page
// up, which needs everything before it.
var appParts = []string{
	"base",       // the page's elements, and the visitor's settings in this browser
	"texts",      // the texts in both languages, and in the modes
	"words",      // the words the search knows
	"search",     // what a search means, and which dishes fit it
	"filter",     // diet, allergens, campuses, meal: what shows
	"status",     // open and closed labels, today's date
	"habits",     // which canteens the visitor usually looks at on which weekday
	"motion",     // cards and dishes glide to their new places; the columns
	"distance",   // nearest canteens first
	"dish",       // opening and closing a dish
	"nutrition",  // an opened dish's nutrition values
	"picker",     // the day and meal picker
	"dock",       // the floating buttons: kept in their place on iPhones, away while typing
	"days",       // in it, the days nothing matches the filters on
	"switching",  // another day, in place
	"topbar",     // the bar that scrolls away and back
	"favourites", // starred canteens and dishes
	"share",      // sharing a dish, and opening a shared link
	"goals",      // what matters to the visitor, which sorts the dishes
	"settings",   // the settings sheet, and the prices shown
	"budget",     // the budget, which puts dearer dishes last
	"selects",    // dropdowns where buttons don't fit
	"modes",      // the Informatiker mode
	"rain",       // its Konami code
	"saved",      // saved pages, offline, and newer menus for the page shown
	"connection", // online or offline
	"install",    // adding the site to the home screen
	"tips",       // tips for new visitors
	"news",       // what's new, after an update
	"week",       // a canteen's week
	"upcoming",   // searching the coming days
	"hint",       // what can be searched for, in the empty search bar
	"qr",         // QR codes, for the sync links
	"sync",       // sync chains: the same settings on the visitor's devices
	"start",      // sets the page up
	"stats",      // the anonymous usage report
}

// code is the site's JavaScript and CSS as browsers get it, by path under static: app.js joined
// from its parts, and all without their comments, which are a good third of the download.
var code = sync.OnceValue(func() map[string][]byte {
	static, _ := fs.Sub(files, "static")
	out := map[string][]byte{}
	for _, pattern := range []string{"*.js", "*.css"} {
		names, _ := fs.Glob(static, pattern)
		for _, name := range names {
			data, _ := fs.ReadFile(static, name)
			out[name] = withoutComments(name, data)
		}
	}
	out["app.js"] = appCode().js
	return out
})

// codeGzip is code compressed, once for all visitors (see gzip.go).
var codeGzip = sync.OnceValue(func() map[string][]byte {
	out := map[string][]byte{}
	for name, data := range code() {
		out[name] = gzipped(data)
	}
	return out
})

// appPart is a part of app.js as browsers get it: its lines, without comments, and the line of
// app.js its first one is.
type appPart struct {
	name  string
	start int
	lines []string
}

// appCode is app.js: its parts one after the other, as script.Join puts them, without their
// comments, in a function, so nothing of it is global. Its third line is APP_PARTS, where each
// part starts, so that the page can say where in its script an error happened as "<part>:<line>"
// (see base.js), the same for every version of a part that didn't change.
var appCode = sync.OnceValue(func() (app struct {
	js    []byte
	parts []appPart
}) {
	script.Join(files, "app", appParts) // panics if a part is missing, or a file isn't listed
	const head = "(() => {\n'use strict';\n%s\n\n"
	line := strings.Count(head, "\n") + 1
	var joined bytes.Buffer
	for i, name := range appParts {
		data, _ := fs.ReadFile(files, "app/"+name+".js")
		data = withoutComments(name+".js", data)
		if i > 0 {
			joined.WriteByte('\n')
			line++
		}
		lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		app.parts = append(app.parts, appPart{name: name, start: line, lines: lines})
		joined.Write(data)
		line += len(lines)
	}
	table := make([]string, len(app.parts))
	for i, p := range app.parts {
		table[i] = fmt.Sprintf("['%s',%d]", p.name, p.start)
	}
	app.js = slices.Concat(fmt.Appendf(nil, head, "const APP_PARTS = ["+strings.Join(table, ",")+"];"), joined.Bytes(), []byte("})();\n"))
	return app
})

// ErrorPlace says whether at is a place in app.js: "<part>:<line>", the line in that part as
// browsers get it (see appCode).
func ErrorPlace(at string) bool {
	_, ok := appLine(at)
	return ok
}

// CodeLine is the code at a place in app.js (see ErrorPlace), trimmed, or "".
func CodeLine(at string) string {
	code, _ := appLine(at)
	code = strings.TrimSpace(code)
	if len(code) > 160 {
		code = code[:157] + "..."
	}
	return code
}

func appLine(at string) (string, bool) {
	name, n, ok := strings.Cut(at, ":")
	line, err := strconv.Atoi(n)
	if !ok || err != nil {
		return "", false
	}
	for _, p := range appCode().parts {
		if p.name == name && line >= 1 && line <= len(p.lines) {
			return p.lines[line-1], true
		}
	}
	return "", false
}

var (
	// A line of JavaScript with nothing but a comment. A comment after code, or within /* */,
	// stays: telling it from a string or a regular expression would take a parser. For the same
	// reason, no line of a string over several lines (`...`) may start with //.
	jsComment = regexp.MustCompile(`(?m)^[ \t]*//.*\n`)
	// How far a line of JavaScript is indented, which browsers don't need either: the reason why
	// no string may go over several lines at all (see TestStaticFiles).
	jsIndent = regexp.MustCompile(`(?m)^[ \t]+`)
	// A CSS comment, with the rest of its line if nothing else is on it. No string in the CSS
	// may contain /*.
	cssComment = regexp.MustCompile(`(?s)/\*.*?\*/(?:[ \t]*\n)?`)
)

// withoutComments removes the comments from a JavaScript or CSS file, and the indentation from
// JavaScript. Every line of code stays a line, so an error's place still leads to it.
func withoutComments(name string, data []byte) []byte {
	if path.Ext(name) == ".css" {
		return cssComment.ReplaceAll(data, nil)
	}
	return jsIndent.ReplaceAll(jsComment.ReplaceAll(data, nil), nil)
}

// serveStatic serves the files of static, the JavaScript and CSS without their comments.
func serveStatic(static fs.FS) http.Handler {
	others := http.FileServerFS(static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if name := strings.TrimPrefix(r.URL.Path, "/"); code()[name] != nil {
			serveCode(w, r, name)
			return
		}
		// No lists of files; and a path that isn't valid, such as %ff, would count as an error of
		// the server.
		if r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/") || !fs.ValidPath(strings.TrimPrefix(r.URL.Path, "/")) {
			http.NotFound(w, r)
			return
		}
		others.ServeHTTP(w, r)
	})
}

func serveCode(w http.ResponseWriter, r *http.Request, name string) {
	data := code()[name]
	w.Header().Add("Vary", "Accept-Encoding")
	if acceptsGzip(r) {
		data = codeGzip()[name]
		w.Header().Set("Content-Encoding", "gzip")
		// Another copy than the one that isn't compressed, so its ETag (see tagged) differs.
		if tag, ok := strings.CutSuffix(w.Header().Get("ETag"), `"`); ok {
			w.Header().Set("ETag", tag+`.gz"`)
		}
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
