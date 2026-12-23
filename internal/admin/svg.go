package admin

import (
	"fmt"
	"html/template"
	"math"
	"strings"
)

// The time charts are drawn in the browser (admin.js), from /admin/data.json. The bars in the
// list of features are drawn here, as inline SVG coloured by classes in admin.css: the site's
// content security policy allows no style attributes.

// Bar draws shares (0 to 1, together at most 1) as the parts of one bar on a track, as wide as
// its place. kind (see featureRow) chooses their colours.
func Bar(kind string, shares []float64) template.HTML {
	const w, h = 100, 8
	var b strings.Builder
	fmt.Fprintf(&b, `<svg class="share kind-%s" viewBox="0 0 %d %d" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="%d" height="%d"/>`, kind, w, h, w, h)
	x := 0.0
	for i, share := range shares {
		width := min(math.Max(0, share)*w, w-x)
		if width == 0 {
			continue
		}
		gap := 0.0 // the surface between two parts
		if x > 0 && width > 1 {
			gap = 0.6
		}
		fmt.Fprintf(&b, `<rect class="p%d" x="%.2f" width="%.2f" height="%d"/>`, i, x+gap, width-gap, h)
		x += width
	}
	b.WriteString("</svg>")
	return template.HTML(b.String())
}
