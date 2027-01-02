package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// A backup is one file: a tar archive of what is worth keeping, compressed, then encrypted with
// AES-256-GCM. Its name says when it was made and is part of what the encryption protects, so none
// can be passed off as another.

// magic starts every backup, and names its format.
const magic = "mensaplan backup 1\n"

// inBackup matches the files of the data directory that go into a backup, and the only ones a
// restore may write. Not photos and logs: the photos come back by themselves, and the logs are only
// of use for a few days.
var inBackup = regexp.MustCompile(`^(menus\.json|monitor\.json|allergens\.json|archive/\d{4}-\d{2}-\d{2}\.json\.gz|sync/[0-9a-f]{32}\.json)$`)

// maxUnpacked is how much a backup may hold.
const maxUnpacked = 2 << 30

// ParseKey reads the key backups are encrypted with: 32 bytes as 64 hex digits.
func ParseKey(text string) ([]byte, error) {
	key, err := hex.DecodeString(text)
	if err != nil || len(key) != 32 {
		return nil, errors.New("the encryption key must be 64 hex digits, as `openssl rand -hex 32` makes them")
	}
	return key, nil
}

func sealer(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// pack makes the backup called name of the data directory dir.
func pack(dir, name string, key []byte) ([]byte, error) {
	var packed bytes.Buffer
	z := gzip.NewWriter(&packed)
	t := tar.NewWriter(z)
	for _, part := range []string{".", "archive", "sync"} {
		entries, err := os.ReadDir(filepath.Join(dir, part))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			file := filepath.ToSlash(filepath.Join(part, e.Name()))
			if !inBackup.MatchString(file) {
				continue
			}
			// The files are only ever replaced as a whole, so each is read complete.
			path := filepath.Join(dir, file)
			raw, err := os.ReadFile(path)
			if errors.Is(err, fs.ErrNotExist) { // a chain that expired meanwhile
				continue
			}
			if err != nil {
				return nil, err
			}
			info, err := os.Stat(path)
			if err != nil {
				return nil, err
			}
			// A chain's file time is its last use (see package chains).
			if err := t.WriteHeader(&tar.Header{Name: file, Mode: 0o600, Size: int64(len(raw)), ModTime: info.ModTime().Truncate(time.Second)}); err != nil {
				return nil, err
			}
			if _, err := t.Write(raw); err != nil {
				return nil, err
			}
		}
	}
	if err := errors.Join(t.Close(), z.Close()); err != nil {
		return nil, err
	}
	aead, err := sealer(key)
	if err != nil {
		return nil, err
	}
	return aead.Seal([]byte(magic), nil, packed.Bytes(), []byte(magic+name)), nil
}

// unpack writes what the backup called name holds into dir, which must be empty.
func unpack(sealed []byte, name string, key []byte, dir string) error {
	rest, ok := bytes.CutPrefix(sealed, []byte(magic))
	if !ok {
		return errors.New("not a backup")
	}
	aead, err := sealer(key)
	if err != nil {
		return err
	}
	packed, err := aead.Open(nil, nil, rest, []byte(magic+name))
	if err != nil {
		return errors.New("can't be decrypted: made with another key, or damaged")
	}
	z, err := gzip.NewReader(bytes.NewReader(packed))
	if err != nil {
		return err
	}
	left := int64(maxUnpacked)
	for t := tar.NewReader(z); ; {
		h, err := t.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if h.Typeflag != tar.TypeReg || !inBackup.MatchString(h.Name) {
			return fmt.Errorf("holds something unexpected: %q", h.Name)
		}
		if left -= h.Size; left < 0 {
			return errors.New("holds too much")
		}
		path := filepath.Join(dir, filepath.FromSlash(h.Name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return err
		}
		if err := write(path, t); err != nil {
			return err
		}
		if err := os.Chtimes(path, h.ModTime, h.ModTime); err != nil {
			return err
		}
	}
}

// write saves a new file.
func write(path string, from io.Reader) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, from)
	return errors.Join(err, f.Close())
}

// readable reports whether a file of the data directory is there and complete: JSON, or JSON in a
// gzip file, which has a checksum.
func readable(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var from io.Reader = f
	if filepath.Ext(path) == ".gz" {
		z, err := gzip.NewReader(f)
		if err != nil {
			return false
		}
		from = z
	}
	raw, err := io.ReadAll(io.LimitReader(from, maxUnpacked))
	return err == nil && json.Valid(raw)
}
