// Package backuptest is a storage service for tests: a server on this computer that keeps files in
// memory and speaks as much of Amazon's S3 protocol as package backup uses. It checks no signatures.
package backuptest

import (
	"bytes"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
)

// Server has one bucket.
type Server struct {
	*httptest.Server
	PerPage int // how many files a list has at most at once

	mu     sync.Mutex
	files  map[string][]byte
	broken bool
	locked bool
}

// New starts a server.
func New() *Server {
	s := &Server{PerPage: 1000, files: map[string][]byte{}}
	s.Server = httptest.NewServer(http.HandlerFunc(s.serve))
	return s
}

// Bucket is the bucket's address.
func (s *Server) Bucket() string { return s.URL + "/bucket" }

// Put saves a file.
func (s *Server) Put(name string, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.files[name] = data
}

// Break makes every request fail from now on, or none.
func (s *Server) Break(broken bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.broken = broken
}

// Lock has the server refuse to delete and overwrite files from now on, or not.
func (s *Server) Lock(locked bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.locked = locked
}

type file struct {
	Key  string
	Size int
}

func (s *Server) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	s.mu.Lock()
	defer s.mu.Unlock()
	name, ok := strings.CutPrefix(r.URL.Path, "/bucket")
	name = strings.TrimPrefix(name, "/")
	switch {
	case s.broken || !ok || !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 "):
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, "<Error><Code>AccessDenied</Code></Error>")
	case r.Method == http.MethodGet && name == "":
		s.list(w, r.FormValue("prefix"), r.FormValue("continuation-token"))
	case s.locked && s.files[name] != nil && (r.Method == http.MethodPut || r.Method == http.MethodDelete):
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, "<Error><Code>ObjectLockedByBucketPolicy</Code></Error>")
	case r.Method == http.MethodPut:
		s.files[name] = bytes.Clone(body)
	case r.Method == http.MethodDelete:
		delete(s.files, name)
		w.WriteHeader(http.StatusNoContent)
	case s.files[name] == nil:
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, "<Error><Code>NoSuchKey</Code></Error>")
	default:
		_, _ = w.Write(s.files[name])
	}
}

// list answers with the files after the one called after.
func (s *Server) list(w io.Writer, prefix, after string) {
	type result struct {
		XMLName               xml.Name `xml:"ListBucketResult"`
		Contents              []file
		IsTruncated           bool
		NextContinuationToken string
	}
	var page result
	for name, data := range s.files {
		if strings.HasPrefix(name, prefix) && name > after {
			page.Contents = append(page.Contents, file{name, len(data)})
		}
	}
	slices.SortFunc(page.Contents, func(a, b file) int { return strings.Compare(a.Key, b.Key) })
	if len(page.Contents) > s.PerPage {
		page.Contents, page.IsTruncated = page.Contents[:s.PerPage], true
		page.NextContinuationToken = page.Contents[s.PerPage-1].Key
	}
	_ = xml.NewEncoder(w).Encode(page)
}
