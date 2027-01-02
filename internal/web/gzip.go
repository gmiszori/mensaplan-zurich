package web

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"hash/crc32"
	"net/http"
	"strings"
)

// This file compresses what the server sends again and again only once, as small as gzip can.
// Caddy compresses the rest (see encode in the Caddyfile), and passes on what is already
// compressed.
//
// A gzip file is a short header, the text compressed in blocks (DEFLATE), and the text's checksum
// and length. So a page with one part that differs can be put together from blocks made before
// (see renderedPage).

// acceptsGzip reports whether a request's sender can read gzip, as every browser and Cloudflare
// can. Whoever refuses it gets the text as it is.
func acceptsGzip(r *http.Request) bool {
	for _, coding := range strings.Split(strings.Join(r.Header.Values("Accept-Encoding"), ","), ",") {
		name, q, _ := strings.Cut(coding, ";")
		if strings.EqualFold(strings.TrimSpace(name), "gzip") {
			return strings.Trim(strings.ReplaceAll(q, " ", ""), "0.") != "q=" // "q=0" refuses it
		}
	}
	return false
}

// deflated is text compressed by itself, so that other blocks may come before it and, unless it
// is the last, after it.
func deflated(text []byte, last bool) []byte {
	var b bytes.Buffer
	w, _ := flate.NewWriter(&b, flate.BestCompression) // writing to memory can't fail
	_, _ = w.Write(text)
	if last {
		_ = w.Close()
	} else {
		_ = w.Flush()
	}
	return b.Bytes()
}

// stored is a short text in blocks that aren't compressed, which takes no time to make.
func stored(text []byte) []byte {
	const most = 1<<16 - 1
	var b []byte
	for len(text) > 0 {
		n := min(len(text), most)
		b = append(b, 0) // not the last block, and not compressed
		b = binary.LittleEndian.AppendUint16(b, uint16(n))
		b = binary.LittleEndian.AppendUint16(b, ^uint16(n))
		b = append(b, text[:n]...)
		text = text[n:]
	}
	return b
}

// gzipFile puts blocks, which hold the parts of a text, together to a gzip file.
func gzipFile(blocks [][]byte, text ...[]byte) []byte {
	out := []byte{0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 255} // gzip, DEFLATE, no name or time, best compression
	out = append(out, bytes.Join(blocks, nil)...)
	sum, size := uint32(0), 0
	for _, part := range text {
		sum = crc32.Update(sum, crc32.IEEETable, part)
		size += len(part)
	}
	out = binary.LittleEndian.AppendUint32(out, sum)
	return binary.LittleEndian.AppendUint32(out, uint32(size))
}

// gzipped is text as a gzip file.
func gzipped(text []byte) []byte { return gzipFile([][]byte{deflated(text, true)}, text) }
