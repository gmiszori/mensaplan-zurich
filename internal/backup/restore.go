package backup

import (
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"time"

	"mensaplan/internal/archive"
	"mensaplan/internal/chains"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
)

// A restore has two steps. Prepare, while the server runs, unpacks and checks the backup in a folder
// of its own. Then the server restarts, and before it opens anything, Apply moves the files to their
// places: those the running server holds in memory would otherwise be overwritten again.

// Folders in the data directory.
const (
	checking = ".backup-check"  // a backup being checked
	prepared = ".restore"       // what Apply puts back
	replaced = "before-restore" // what the latest restore replaced, to undo it by hand
)

// Contents says what a backup holds.
type Contents struct {
	Days        int // archived ones
	First, Last string
	Chains      int
	Statistics  int // days of them
	Allergens   int
	Menus       int // days of the site's own menus
}

// inspect opens what was unpacked into dir as the server does when it starts, and fails if anything
// in it can't be read. dir may be changed by that.
func inspect(dir string, zone *time.Location) (Contents, error) {
	var c Contents
	bad := func(file string, err error) (Contents, error) {
		return c, fmt.Errorf("%s can't be read: %w", file, err)
	}
	damaged := errors.New("damaged")
	// First whether each file is complete: opening sorts out some of what isn't.
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && !readable(path) {
			rel, _ := filepath.Rel(dir, path)
			err = fmt.Errorf("%s is damaged", rel)
		}
		return err
	})
	if err != nil {
		return c, err
	}

	store, err := menu.Open(filepath.Join(dir, "menus.json"))
	if err == nil && store.Moved() != "" {
		err = damaged
	}
	if err != nil {
		return bad("menus.json", err)
	}
	c.Menus = len(store.Dates())

	mon, err := monitor.Open(filepath.Join(dir, "monitor.json"), zone)
	if err == nil && mon.Moved() != "" {
		err = damaged
	}
	if err != nil {
		return bad("monitor.json", err)
	}
	c.Statistics = len(mon.Snapshot().Days)

	names, err := menu.OpenAllergenNames(filepath.Join(dir, "allergens.json"))
	if err == nil && names.Moved() != "" {
		err = damaged
	}
	if err != nil {
		return bad("allergens.json", err)
	}
	c.Allergens = len(names.List())

	past := &archive.Archive{Dir: filepath.Join(dir, "archive")}
	days, err := past.Days()
	if err != nil {
		return bad("archive", err)
	}
	for _, day := range days {
		if _, err := past.Day(day); err != nil {
			return bad("archive/"+day, err)
		}
	}
	if c.Days = len(days); c.Days > 0 {
		c.First, c.Last = days[0], days[len(days)-1]
	}

	sync, err := chains.Open(filepath.Join(dir, "sync"), slog.New(slog.DiscardHandler))
	if err != nil {
		return bad("sync", err)
	}
	c.Chains = sync.Count()
	return c, nil
}

// check unpacks a backup into a folder of its own, opens everything in it, and deletes the folder.
func check(dir string, sealed []byte, name string, key []byte, zone *time.Location) (c Contents, err error) {
	tmp := filepath.Join(dir, checking)
	if err := os.RemoveAll(tmp); err != nil { // what a crash left
		return c, err
	}
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		return c, err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(tmp)) }()
	if err := unpack(sealed, name, key, tmp); err != nil {
		return c, err
	}
	return inspect(tmp, zone)
}

// prepare checks a backup and leaves it unpacked for Apply.
func prepare(dir string, sealed []byte, name string, key []byte, zone *time.Location) (Contents, error) {
	c, err := check(dir, sealed, name, key, zone)
	if err != nil {
		return c, err
	}
	tmp, ready := filepath.Join(dir, checking), filepath.Join(dir, prepared)
	if err := errors.Join(os.RemoveAll(ready), os.RemoveAll(filepath.Join(dir, replaced)), os.MkdirAll(tmp, 0o700)); err != nil {
		return c, err
	}
	if err := unpack(sealed, name, key, tmp); err != nil {
		return c, errors.Join(err, os.RemoveAll(tmp))
	}
	// Only complete does it have the name that Apply looks for.
	if err := os.Rename(tmp, ready); err != nil {
		return c, err
	}
	syscall.Sync() // all at once: one by one, thousands of sync chains would take long
	return c, nil
}

// Apply finishes a restore that the server restarted for, if there is one, and says how many files it
// put back. It must run before anything in the data directory dir is opened.
//
// The statistics and the allergen names are as in the backup afterwards. Of the archived days and the
// sync chains, which are only ever added to or newer than in the backup, just those missing or damaged
// come back. So do the site's menus, or else the days of them that are over and that the archive doesn't
// have: the sources don't tell them any more. What is replaced moves to the folder before-restore.
// If the server stops halfway, the next start goes on.
func Apply(dir string, zone *time.Location) (restored int, err error) {
	ready := filepath.Join(dir, prepared)
	err = filepath.WalkDir(ready, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		file, err := filepath.Rel(ready, path)
		if err != nil {
			return err
		}
		if !inBackup.MatchString(filepath.ToSlash(file)) {
			return nil
		}
		live := filepath.Join(dir, file)
		if file != "monitor.json" && file != "allergens.json" && readable(live) {
			if file == "menus.json" {
				return addPast(live, path, filepath.Join(dir, "archive"), time.Now().In(zone).Format(time.DateOnly))
			}
			return nil
		}
		if _, err := os.Stat(live); err == nil {
			old := filepath.Join(dir, replaced, file)
			if err := os.MkdirAll(filepath.Dir(old), 0o700); err != nil {
				return err
			}
			if err := os.Rename(live, old); err != nil {
				return err
			}
		}
		if err := os.MkdirAll(filepath.Dir(live), 0o700); err != nil {
			return err
		}
		if err := os.Rename(path, live); err != nil {
			return err
		}
		restored++
		return nil
	})
	if errors.Is(err, fs.ErrNotExist) && restored == 0 {
		return 0, nil // nothing to restore
	}
	if err != nil {
		return restored, err
	}
	return restored, os.RemoveAll(ready)
}

// addPast adds the menus of the days before today that only the backup has to the live ones. The next
// refresh archives them.
func addPast(live, saved, archived, today string) error {
	from, err := menu.Open(saved)
	if err != nil {
		return err
	}
	to, err := menu.Open(live)
	if err != nil {
		return err
	}
	has, err := (&archive.Archive{Dir: archived}).Days()
	if err != nil {
		return err
	}
	has = append(has, to.Dates()...)
	added := false
	for date, canteens := range from.Past(today) {
		if slices.Contains(has, date) {
			continue
		}
		for canteen, day := range canteens {
			to.Replace(canteen, date, date, map[string]menu.Day{date: day})
			added = true
		}
	}
	if !added {
		return nil
	}
	return to.Save()
}
