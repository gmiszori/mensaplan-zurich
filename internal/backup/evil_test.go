package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"testing"
)

// evil is a backup, made with the right key, of one file called name.
func evil(t *testing.T, name string) []byte {
	t.Helper()
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	w := tar.NewWriter(z)
	if err := w.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: 2}); err != nil {
		t.Fatal(err)
	}
	_, _ = w.Write([]byte("{}"))
	_ = w.Close()
	_ = z.Close()
	aead, err := sealer(key)
	if err != nil {
		t.Fatal(err)
	}
	return aead.Seal([]byte(magic), nil, b.Bytes(), []byte(magic+"n"))
}
