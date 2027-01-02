package food2050

import (
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Next.js pages carry their data to the browser in a format called the React Server
// Components (RSC) payload. It arrives in <script> tags as text chunks,
//
//	self.__next_f.push([1,"..."])
//
// and the concatenated text is a list of numbered rows, one per line:
//
//	14:{"outlet":{"menuCategory":{...}}}
//	15:I["chunk.js","default"]
//
// To keep the page small, an object that appears twice is written only once; later copies
// are replaced by a reference string such as "$14:props:outlet:menuCategory:...:allergen",
// meaning "row 14, then follow these keys". nextData reads the rows and follows those
// references, so callers always get complete objects.

type nextData struct {
	rows  map[string]any
	order []string // row ids in page order, so results come out in a stable order
	steps int      // parts of references followed by find so far, see maxValues
}

// chunkPattern matches one data chunk: self.__next_f.push([1,"..."])
var chunkPattern = regexp.MustCompile(`(?s)self\.__next_f\.push\((\[.*?\])\)</script>`)

// parseNextData extracts and parses the RSC rows embedded in an HTML page.
func parseNextData(html []byte) *nextData {
	var b strings.Builder
	for _, m := range chunkPattern.FindAllSubmatch(html, -1) {
		var chunk []any
		if json.Unmarshal(m[1], &chunk) != nil || len(chunk) < 2 {
			continue
		}
		if s, ok := chunk[1].(string); ok {
			b.WriteString(s)
		}
	}
	return parseRows(b.String())
}

// maxTextHead is how far into a text row the comma after its length is looked for: a length has
// 16 digits at most. Without a limit, each row without a comma would be searched to the page's end.
const maxTextHead = 32

// parseRows splits the payload into rows. A row is "<hex id>:<value>". Most values are JSON,
// sometimes after a one- or two-letter tag ("I[...]" for code modules). "T<hex length>,"
// starts a text row of that many bytes, which we skip.
func parseRows(text string) *nextData {
	d := &nextData{rows: map[string]any{}}
	for i := 0; i < len(text); {
		colon := strings.IndexByte(text[i:], ':')
		if colon < 0 {
			break
		}
		id := text[i : i+colon]
		i += colon + 1
		if !isHex(id) { // e.g. ":HL[...]", a resource hint without an id
			i = nextLine(text, i)
			continue
		}
		// Text row: skip exactly the announced number of bytes.
		if strings.HasPrefix(text[i:], "T") {
			if comma := strings.IndexByte(text[i:min(i+maxTextHead, len(text))], ','); comma > 1 && isHex(text[i+1:i+comma]) {
				start := i + comma + 1
				n, err := strconv.ParseInt(text[i+1:i+comma], 16, 0)
				// A length too big to read or past the end leaves nothing more to parse.
				if err != nil || int(n) > len(text)-start {
					i = len(text)
					continue
				}
				i = start + int(n)
				continue
			}
		}
		// Skip a type tag such as "I" or "HL" in front of the JSON. Some rows are only a tag
		// ("5:X"); they carry nothing we need.
		for i < len(text) && text[i] >= 'A' && text[i] <= 'Z' {
			i++
		}
		if i >= len(text) || text[i] == '\n' {
			i = nextLine(text, i)
			continue
		}
		dec := json.NewDecoder(strings.NewReader(text[i:]))
		var v any
		if err := dec.Decode(&v); err != nil {
			i = nextLine(text, i)
			continue
		}
		d.rows[id] = v
		d.order = append(d.order, id)
		i += int(dec.InputOffset())
		if i < len(text) && text[i] == '\n' {
			i++
		}
	}
	return d
}

// maxValues is how many values (objects, lists, strings, numbers) the objects that one call
// of find returns may hold in all, counting every copy of a referenced object. A real page
// needs a few thousand. Without a limit, a page whose rows point at the same rows over and over
// would expand exponentially and hang the refresh. The same goes for how many references it
// follows, counted by their parts, as following one can take following others.
const maxValues = 200_000

// maxBytes is how much text (strings and the names of fields) these objects may hold in all,
// copies counted too: a long text referred to thousands of times would fill the memory. The
// largest of the recorded pages in testdata holds some 20 KB.
const maxBytes = 4 << 20 // 4 MB

// maxDepth is how deeply objects may nest, references included. Real pages stay far below it.
const maxDepth = 100

var errTooLarge = fmt.Errorf("page data expands to more than %d values or %d bytes", maxValues, maxBytes)

// size is how much an expanded object holds.
type size struct{ values, bytes int }

func (s *size) add(o size) {
	s.values += o.values
	s.bytes += o.bytes
}

func (s size) tooLarge() bool { return s.values > maxValues || s.bytes > maxBytes }

// find returns, as JSON, every object whose "__typename" is one of typenames, with all
// references inside it replaced by the objects they point to. It fails if those objects
// would hold more than maxValues values or maxBytes of text.
func (d *nextData) find(typenames ...string) ([]json.RawMessage, error) {
	r := &resolver{d: d, done: map[string]resolved{}, active: map[string]bool{}}
	d.steps = 0
	var out []json.RawMessage
	var total size
	var walk func(v any) error
	walk = func(v any) error {
		switch v := v.(type) {
		case map[string]any:
			if name, ok := v["__typename"].(string); ok && slices.Contains(typenames, name) {
				obj, n := r.resolve(v, 0)
				if total.add(n); total.tooLarge() || d.steps > maxValues {
					return errTooLarge
				}
				if raw, err := json.Marshal(obj); err == nil {
					out = append(out, raw)
				}
				return nil
			}
			for _, k := range slices.Sorted(maps.Keys(v)) {
				if err := walk(v[k]); err != nil {
					return err
				}
			}
		case []any:
			for _, x := range v {
				if err := walk(x); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, id := range d.order {
		if err := walk(d.rows[id]); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// resolver replaces references with their targets for one call of find.
type resolver struct {
	d      *nextData
	done   map[string]resolved // reference -> what it resolved to, so each is resolved once
	active map[string]bool     // references being resolved: meeting one of them again is a loop
}

type resolved struct {
	v any
	n size // what v holds, counting copies
}

// resolve returns a copy of v with every reference replaced by its target, and how much
// that copy holds. A reference met again is not resolved again: its result is reused (and
// counted again). A loop of references, or nesting deeper than maxDepth, becomes nil. Once
// that is too large, resolve stops early: the caller fails anyway.
func (r *resolver) resolve(v any, depth int) (any, size) {
	one := size{values: 1}
	if depth > maxDepth {
		return nil, one
	}
	switch v := v.(type) {
	case string:
		if !isRef(v) {
			return v, size{1, len(v)}
		}
		if res, ok := r.done[v]; ok {
			return res.v, res.n
		}
		if r.active[v] {
			return nil, one
		}
		r.active[v] = true
		out, n := r.resolve(r.d.lookup(v, 0), depth+1)
		delete(r.active, v)
		r.done[v] = resolved{out, n}
		return out, n
	case map[string]any:
		out := make(map[string]any, len(v))
		n := one
		for k, x := range v {
			var xn size
			out[k], xn = r.resolve(x, depth+1)
			n.bytes += len(k)
			if n.add(xn); n.tooLarge() {
				break
			}
		}
		return out, n
	case []any:
		out := make([]any, len(v))
		n := one
		for i, x := range v {
			var xn size
			out[i], xn = r.resolve(x, depth+1)
			if n.add(xn); n.tooLarge() {
				break
			}
		}
		return out, n
	default:
		return v, one
	}
}

// lookup follows a reference such as "$14:props:outlet:menuItems:0:dish".
// Past maxValues parts of references, it finds nothing: find fails then.
func (d *nextData) lookup(ref string, depth int) any {
	if d.steps > maxValues {
		return nil
	}
	parts := strings.Split(ref[1:], ":")
	if d.steps += len(parts); d.steps > maxValues {
		return nil
	}
	v := d.rows[parts[0]]
	for _, key := range parts[1:] {
		if s, ok := v.(string); ok && isRef(s) && depth < 40 {
			v = d.lookup(s, depth+1)
		}
		switch x := v.(type) {
		case map[string]any:
			v = x[key]
		case []any:
			// A React element is written as ["$", type, key, props]; "props" means its 4th entry.
			if key == "props" && len(x) == 4 && x[0] == "$" {
				v = x[3]
				continue
			}
			n, err := strconv.Atoi(key)
			if err != nil || n < 0 || n >= len(x) {
				return nil
			}
			v = x[n]
		default:
			return nil
		}
	}
	return v
}

// isRef reports whether s is a reference to a row: "$" followed by a hex row id. Other
// strings starting with "$" ("$undefined", "$L1b", "$$text") are something else.
func isRef(s string) bool {
	if len(s) < 2 || s[0] != '$' {
		return false
	}
	id, _, _ := strings.Cut(s[1:], ":")
	return isHex(id)
}

func isHex(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') {
			return false
		}
	}
	return true
}

func nextLine(text string, i int) int {
	if nl := strings.IndexByte(text[i:], '\n'); nl >= 0 {
		return i + nl + 1
	}
	return len(text)
}
