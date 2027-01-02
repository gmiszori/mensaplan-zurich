package admin

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"mensaplan/internal/backup"
)

// This file is the section "Backups and recovery" under Data (see package backup). Its buttons post
// to /admin/backup, which starts the work and answers at once; backups.js then asks
// /admin/manage.json until it is done.

// shownBackups is how many are listed; the others open below them.
const shownBackups = 5

type backupsView struct {
	On      bool
	Listed  bool   // whether it is known which there are
	Problem string // what is wrong with them, "" if nothing is
	Locked  bool   // the storage refuses to delete them
	Doing   string // what runs now, as text, or ""
	// What was done last and how it went: the class of the status dot, and the text.
	LastStatus, Last string
	New, Older       []backupRow // the newest first
}

type backupRow struct {
	Name, When, Ago, Size string
}

func (p *Page) backups(now time.Time) backupsView {
	if p.Backups == nil {
		return backupsView{}
	}
	s := p.Backups.State()
	v := backupsView{On: true, Listed: s.Listed, Problem: s.Problem, Locked: s.Locked == backup.LockOn}
	which := func(name string) string {
		made, ok := backup.Made(name)
		if !ok {
			return "the backup"
		}
		return "the backup of " + made.In(p.Zone).Format("Mon 02.01.2006 15:04")
	}
	for i, b := range s.Backups {
		row := backupRow{Name: b.Name, When: b.At.In(p.Zone).Format("Mon 02.01.2006 15:04"), Ago: duration(now.Sub(b.At)), Size: bytesText(b.Size)}
		if i < shownBackups {
			v.New = append(v.New, row)
		} else {
			v.Older = append(v.Older, row)
		}
	}
	switch s.Doing {
	case backup.Make:
		v.Doing = "Making a backup, and checking it…"
	case backup.Check:
		v.Doing = "Checking " + which(s.Name) + "…"
	case backup.Restore:
		v.Doing = "Restoring " + which(s.Name) + ": the server restarts…"
	}
	if r := s.Last; r != nil {
		v.LastStatus, v.Last = "open", when(r.At.In(p.Zone), now)+": "
		switch {
		case r.Err != "":
			v.LastStatus = "closed"
			v.Last += map[string]string{backup.Make: "no backup made: ", backup.Check: which(r.Name) + " can't be used: ", backup.Restore: "not restored: "}[r.What] + r.Err
		case r.What == backup.Restore:
			v.Last += "restored, " + counted(r.Files, "file") + " put back"
		default:
			v.Last += map[string]string{backup.Make: "made and checked ", backup.Check: "checked "}[r.What] + which(r.Name) + ". All of it can be restored: " + holds(r.Contents)
		}
	}
	return v
}

// holds is what a backup holds, as text.
func holds(c backup.Contents) string {
	parts := []string{"no past days"}
	if c.Days > 0 {
		short := func(day string) string {
			t, _ := time.Parse(time.DateOnly, day)
			return t.Format("02.01.2006")
		}
		parts[0] = fmt.Sprintf("menus of %s (%s to %s)", counted(c.Days, "past day"), short(c.First), short(c.Last))
	}
	return strings.Join(append(parts, "statistics of "+counted(c.Statistics, "day"), counted(c.Chains, "sync chain"), counted(c.Allergens, "allergen name")), ", ")
}

// startBackup makes a backup, or checks or restores the one called name.
func (p *Page) startBackup(w http.ResponseWriter, what, name string) {
	if p.Backups == nil {
		http.Error(w, "no backups here", http.StatusNotFound)
		return
	}
	if what != backup.Make && what != backup.Check && what != backup.Restore {
		http.Error(w, "no such thing to do", http.StatusBadRequest)
		return
	}
	switch err := p.Backups.Start(what, name); {
	case errors.Is(err, backup.ErrBusy):
		http.Error(w, err.Error(), http.StatusConflict)
	case err != nil:
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		w.WriteHeader(http.StatusAccepted)
	}
}
