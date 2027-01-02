// Package backup keeps copies of what the server can't get again somewhere else, and brings them
// back: the archive of past menus, the statistics, the sync chains and what the allergen names stand
// for (see inBackup).
//
// Every night, the files go into one encrypted file (file.go), which is opened as in a real restore,
// saved in a bucket of another service (s3.go) and downloaded again to compare, so a backup that
// couldn't be used is noticed the same night. Those of the last Keep are kept. The admin page lists them, and can
// make, check and restore one (restore.go).
//
// Whoever takes over the server has the bucket's key too. What keeps them from deleting the backups
// is a lock on the bucket, which the key can't lift: the storage refuses to delete or overwrite a file
// for its first 30 days. Whether there is one is tried out with every backup (tryLock).
//
// The key they are encrypted with isn't in them: without a copy of it elsewhere, they are of no use
// once the server is gone.
package backup

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"sync"
	"time"
)

const (
	// Keep is how long a backup is kept; the newest few always are. A day more than the bucket's lock.
	Keep       = 31 * 24 * time.Hour
	keepAlways = 7
	// Late is how old the newest backup may be before something must be wrong.
	Late = 50 * time.Hour
	// The time of night it is made at, in the server's time zone.
	hour, minute = 3, 30
	// again is how long after a failure it is tried again.
	again = time.Hour
)

const (
	prefix    = "mensaplan-"
	nameForm  = prefix + "20060102T150405Z" + extension
	extension = ".backup"
	lockTest  = prefix + "lock-test" // starts like the backups, as a lock can be for some names only
)

var namePattern = regexp.MustCompile(`^` + prefix + `\d{8}T\d{6}Z\.backup$`)

// Storage is where backups are kept (a Bucket).
type Storage interface {
	Put(ctx context.Context, name string, data []byte) error
	Get(ctx context.Context, name string) ([]byte, error)
	List(ctx context.Context, prefix string) ([]object, error)
	Delete(ctx context.Context, name string) error
}

// Service makes the backups of a data directory.
type Service struct {
	Dir     string
	Storage Storage
	Key     []byte
	Zone    *time.Location
	Log     *slog.Logger
	// Restart stops the server, for Docker to start it again: the end of a restore.
	Restart func()

	now func() time.Time // time.Now, but in tests

	mu     sync.Mutex
	ctx    context.Context // Run's, for what Start starts
	state  State
	failed time.Time // when the latest backup failed, until one is made
}

// Restored notes that the server has just finished a restore (see Apply), for the admin page.
func (s *Service) Restored(files int, err error) {
	r := &Result{What: Restore, At: s.time(), Files: files}
	if err != nil {
		r.Err = err.Error()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Last = r
}

// Info is a backup.
type Info struct {
	Name string
	At   time.Time
	Size int64
}

// Made says when the backup called name was made.
func Made(name string) (time.Time, bool) {
	at, err := time.Parse(nameForm, name)
	return at, err == nil && namePattern.MatchString(name)
}

// What can be asked for (see Start), also as the Doing of State.
const (
	Make    = "make"
	Check   = "check"
	Restore = "restore"
)

// State is what the admin page shows.
type State struct {
	Backups []Info // the newest first
	Listed  bool   // whether that is known yet
	Doing   string // Make, Check or Restore while that runs, else ""
	Name    string // the backup that is checked or restored
	Last    *Result
	Locked  Lock
	// Problem is what is wrong with the backups, "" if nothing is.
	Problem string
}

// Lock says whether the storage keeps the backups from being deleted from this server.
type Lock int

// What is known of the lock.
const (
	LockUnknown Lock = iota
	LockOn
	LockOff
)

// Result is how the latest thing done went.
type Result struct {
	What, Name string
	At         time.Time
	Err        string // "" if it went well
	Contents   Contents
	Files      int // how many a finished restore put back
}

var (
	// ErrBusy is Start's answer while something else runs.
	ErrBusy = errors.New("a backup, check or restore is running already")
	// ErrNoBackup is its answer for a backup that isn't there.
	ErrNoBackup = errors.New("no such backup")
)

func (s *Service) time() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// Run makes the nightly backups until ctx is done.
func (s *Service) Run(ctx context.Context) {
	s.mu.Lock()
	s.ctx = ctx
	s.mu.Unlock()
	if err := s.list(ctx); err != nil {
		s.Log.Warn("the backups can't be listed yet", "err", err)
	} else {
		s.tryLock(ctx)
	}
	timer := time.NewTimer(time.Minute) // the first refresh has the server busy enough
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.nightly(ctx)
		timer.Reset(5 * time.Minute)
	}
}

// nightly makes a backup if it is time for one.
func (s *Service) nightly(ctx context.Context) {
	s.mu.Lock()
	listed, wait := s.state.Listed, s.time().Sub(s.failed) < again
	s.mu.Unlock()
	if !listed {
		if wait {
			return
		}
		err := s.list(ctx)
		s.note(ctx, err) // also that it works again: the next backup may be a day away
		if err != nil {
			return
		}
	}
	if s.due() {
		if err := s.begin(Make, ""); err == nil {
			s.do(ctx, Make, "")
		}
	}
}

// due reports whether the newest backup is from before the last time one should have been made, and
// the latest try isn't too recent.
func (s *Service) due() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.time().In(s.Zone)
	if now.Sub(s.failed) < again {
		return false
	}
	at := time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, s.Zone)
	if at.After(now) {
		at = at.AddDate(0, 0, -1)
	}
	return len(s.state.Backups) == 0 || s.state.Backups[0].At.Before(at)
}

// State says how the backups are.
func (s *Service) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.state
	out.Backups = slices.Clone(out.Backups)
	switch {
	case out.Problem != "":
	case out.Listed && len(out.Backups) > 0 && s.time().Sub(out.Backups[0].At) > Late:
		out.Problem = "the newest is from " + out.Backups[0].At.In(s.Zone).Format("02.01.2006 15:04")
	case out.Locked == LockOff:
		out.Problem = "they aren't locked, so whoever gets into this server can delete them: add a lock rule to the bucket"
	}
	return out
}

// Start makes a backup, or checks or restores the one called name, in the background.
func (s *Service) Start(what, name string) error {
	if err := s.begin(what, name); err != nil {
		return err
	}
	s.mu.Lock()
	ctx := cmp.Or(s.ctx, context.Background())
	s.mu.Unlock()
	go s.do(ctx, what, name)
	return nil
}

// begin takes the turn: one thing is done at a time.
func (s *Service) begin(what, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.Doing != "" {
		return ErrBusy
	}
	if what != Make && !slices.ContainsFunc(s.state.Backups, func(b Info) bool { return b.Name == name }) {
		return ErrNoBackup
	}
	s.state.Doing, s.state.Name = what, name
	return nil
}

// do does what begin took the turn for.
func (s *Service) do(ctx context.Context, what, name string) {
	r := Result{What: what, Name: name}
	var err error
	switch what {
	case Make:
		r.Name, r.Contents, err = s.make(ctx)
	case Check:
		r.Contents, err = s.check(ctx, name)
	case Restore:
		r.Contents, err = s.restore(ctx, name)
	default:
		err = errors.New("no such thing to do")
	}
	s.finish(ctx, r, err)
}

// finish notes how something went.
func (s *Service) finish(ctx context.Context, r Result, err error) {
	if r.What == Make {
		s.note(ctx, err)
	} else if err != nil && ctx.Err() == nil {
		s.Log.Error("a backup can't be used", "backup", r.Name, "asked", r.What, "err", err)
	}
	r.At = s.time()
	if err != nil {
		r.Err = err.Error()
	}
	s.mu.Lock()
	s.state.Last = &r
	restart := r.What == Restore && err == nil && s.Restart != nil
	if !restart { // else it stays busy until the server has stopped
		s.state.Doing, s.state.Name = "", ""
	}
	s.mu.Unlock()
	if err == nil {
		s.Log.Info(map[string]string{Make: "backup made and checked", Check: "backup checked", Restore: "restarting to restore a backup"}[r.What],
			"backup", r.Name, "days", r.Contents.Days, "chains", r.Contents.Chains)
	}
	if restart {
		s.Restart()
	}
}

// note keeps what is wrong with the backups, if anything is.
func (s *Service) note(ctx context.Context, err error) {
	if err != nil && ctx.Err() != nil {
		return // the server stops
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.failed, s.state.Problem = time.Time{}, ""
		return
	}
	s.failed, s.state.Problem = s.time(), "the latest failed: "+err.Error()
	s.Log.Error("backup failed, tried again in an hour", "err", err)
}

// list asks the storage which backups there are.
func (s *Service) list(ctx context.Context) error {
	files, err := s.Storage.List(ctx, prefix)
	if err != nil {
		return fmt.Errorf("listing the backups: %w", err)
	}
	var found []Info
	for _, f := range files {
		if at, ok := Made(f.Key); ok {
			found = append(found, Info{f.Key, at, f.Size})
		}
	}
	slices.SortFunc(found, func(a, b Info) int { return b.At.Compare(a.At) })
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Backups, s.state.Listed = found, true
	return nil
}

// make makes a backup, makes sure that it can be restored and arrived, and deletes those that are too
// old. One that can't be restored isn't saved: tried again every hour, they would fill the bucket,
// which keeps each for a month.
func (s *Service) make(ctx context.Context) (name string, c Contents, err error) {
	name = s.time().UTC().Format(nameForm)
	sealed, err := pack(s.Dir, name, s.Key)
	if err != nil {
		return name, c, err
	}
	if c, err = check(s.Dir, sealed, name, s.Key, s.Zone); err != nil {
		return name, c, fmt.Errorf("checking it: %w", err)
	}
	if err := s.Storage.Put(ctx, name, sealed); err != nil {
		return name, c, fmt.Errorf("saving it: %w", err)
	}
	arrived, err := s.Storage.Get(ctx, name)
	if err != nil {
		return name, c, fmt.Errorf("reading it again: %w", err)
	}
	if !bytes.Equal(arrived, sealed) {
		return name, c, errors.New("the storage has another file than was sent")
	}
	s.tryLock(ctx)
	if err := s.list(ctx); err != nil {
		return name, c, err
	}
	// Only now, as there is a new one that works.
	s.mu.Lock()
	all := slices.Clone(s.state.Backups)
	s.mu.Unlock()
	var failed error
	for i, b := range all {
		if i >= keepAlways && s.time().Sub(b.At) > Keep {
			failed = errors.Join(failed, s.Storage.Delete(ctx, b.Name))
		}
	}
	if failed != nil { // locked for longer, say
		s.Log.Warn("old backups can't be deleted", "err", failed)
	}
	return name, c, s.list(ctx)
}

// tryLock finds out whether this server could delete backups, with a small file of its own.
func (s *Service) tryLock(ctx context.Context) {
	// Refused if it is there already, and locked.
	if err := s.Storage.Put(ctx, lockTest, []byte("Tells whether files here can be deleted.\n")); err != nil && !errors.Is(err, errRefused) {
		return
	}
	locked := LockOff
	if err := s.Storage.Delete(ctx, lockTest); errors.Is(err, errRefused) {
		locked = LockOn
	} else if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Locked = locked
}

// check downloads a backup and opens it as a restore would.
func (s *Service) check(ctx context.Context, name string) (Contents, error) {
	sealed, err := s.Storage.Get(ctx, name)
	if err != nil {
		return Contents{}, err
	}
	return check(s.Dir, sealed, name, s.Key, s.Zone)
}

// restore downloads a backup and prepares everything for Apply.
func (s *Service) restore(ctx context.Context, name string) (Contents, error) {
	sealed, err := s.Storage.Get(ctx, name)
	if err != nil {
		return Contents{}, err
	}
	return prepare(s.Dir, sealed, name, s.Key, s.Zone)
}
