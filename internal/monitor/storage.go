package monitor

import (
	"io/fs"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// storageEvery is how often Sample measures the data directory: walking every photo each
// minute would be wasted work, as it grows slowly.
const storageEvery = 10 * time.Minute

// Storage is the size of the data directory, in bytes, by what is in it, and the space left
// on its disk.
type Storage struct {
	Photos  int64 `json:"photos"`
	Menus   int64 `json:"menus"`   // menus.json
	Archive int64 `json:"archive"` // the menus of past days
	Other   int64 `json:"other"`   // logs, sync chains, monitor.json
	Free    int64 `json:"free"`    // left on the disk; -1 if unknown
}

// Total is the data directory's size.
func (s Storage) Total() int64 { return s.Photos + s.Menus + s.Archive + s.Other }

// SetStorageDir has Sample note the size of the data directory dir, the day's latest, every
// storageEvery.
func (m *Monitor) SetStorageDir(dir string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.storageDir = dir
}

// measureStorage measures dir.
func measureStorage(dir string) Storage {
	s := Storage{Free: -1}
	_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil // a file removed meanwhile, say: counted next time
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(dir, path)
		top, _, _ := strings.Cut(filepath.ToSlash(rel), "/")
		switch {
		case top == "photos":
			s.Photos += info.Size()
		case strings.HasPrefix(top, "menus.json"):
			s.Menus += info.Size()
		case top == "archive":
			s.Archive += info.Size()
		default:
			s.Other += info.Size()
		}
		return nil
	})
	var disk syscall.Statfs_t
	if syscall.Statfs(dir, &disk) == nil {
		s.Free = int64(disk.Bavail) * int64(disk.Bsize)
	}
	return s
}
