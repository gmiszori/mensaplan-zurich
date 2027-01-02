package web

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"regexp"
	"slices"
)

// This file is about the static files: their version, their caching, and the iPhone's launch images.

// StaticVersion is the static files' version, as the page appends it to their links.
func (s *Server) StaticVersion() string {
	static, _ := fs.Sub(files, "static")
	return staticVersion(static)
}

// staticVersion is a short hash of all static files, as they are served. The page links to
// /static/app.css?v=<version>, so after a deploy that changed a file, browsers load the new
// one instead of an outdated copy from their cache.
func staticVersion(static fs.FS) string {
	sum := sha256.New()
	for _, path := range slices.Sorted(maps.Keys(code())) {
		sum.Write([]byte(path))
		sum.Write(code()[path])
	}
	_ = fs.WalkDir(static, ".", func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && code()[path] == nil {
			data, _ := fs.ReadFile(static, path)
			sum.Write([]byte(path))
			sum.Write(data)
		}
		return nil
	})
	return hex.EncodeToString(sum.Sum(nil)[:6])
}

// launchImage is an image an iPhone shows while the site, added to the home screen, starts,
// with the screens it is for.
type launchImage struct {
	Path  string // under /static/
	Media string // e.g. "(device-width: 390px) and ... and (prefers-color-scheme: dark)"
}

// launchImages lists the launch images in static/launch, made by test/browser/launch-images.mjs.
// iOS shows one only on a screen of exactly its size, so each is named for its screen, in
// points and pixels per point, and its colours: 390x844x3-dark.png. On a cold start the
// service worker takes iOS some seconds to start, which the image fills instead of a blank
// screen. It can only follow the phone's light or dark mode, not the theme picked on the site.
// The media queries leave out (orientation: portrait), which is reported to keep iOS from
// showing any of them, as is a page without apple-mobile-web-app-capable (see page.html).
// iOS saves the image when the site is added to the home screen, so an icon added before a
// change keeps the old one.
func launchImages(static fs.FS) []launchImage {
	names, _ := fs.Glob(static, "launch/*.png")
	name := regexp.MustCompile(`^launch/(\d+)x(\d+)x(\d)-(light|dark)\.png$`)
	var images []launchImage
	for _, path := range names {
		m := name.FindStringSubmatch(path)
		if m == nil {
			continue
		}
		images = append(images, launchImage{Path: path, Media: fmt.Sprintf(
			"(device-width: %spx) and (device-height: %spx) and (-webkit-device-pixel-ratio: %s) and (prefers-color-scheme: %s)",
			m[1], m[2], m[3], m[4])})
	}
	return images
}

// cacheStatic lets browsers keep links with the current version (?v=...) for a year, since their
// content never changes, and those without one (fonts, the icon) for a day. After that, a browser
// asks whether its copy is still current (see tagged). Another version, of a page from before or
// after a deploy, gets the current files too, which nobody may keep under that address: not
// Cloudflare either, which would go on giving them to everyone.
func (s *Server) cacheStatic(h http.Handler) http.Handler {
	h = s.tagged(h)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch q := r.URL.Query(); {
		case !q.Has("v"):
			w.Header().Set("Cache-Control", "public, max-age=86400")
		case q.Get("v") == s.version:
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			w.Header().Set("Cache-Control", "no-store")
		}
		h.ServeHTTP(w, r)
	})
}

// tagged marks what h serves with the static files' version (ETag), so that a browser that has it
// already gets a short "not modified" instead of all of it again. Any deploy that changes a static
// file changes the version, so an outdated copy never counts as current.
func (s *Server) tagged(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"`+s.version+`"`)
		h.ServeHTTP(w, r)
	})
}
