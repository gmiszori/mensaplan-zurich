// Mensaplan Zürich: the menus of the ETH, UZH and other canteens in Zurich (and Basel), on one page.
//
// This file wires the parts together:
//
//	catalog   which canteens exist and where their menus come from (canteens.json)
//	eth       reads menus from ETH's menu API
//	sv        reads the weights of the portions at ETH's canteens from SV Group's website
//	food2050  reads menus from app.food2050.ch (UZH and other ZFV canteens)
//	refresh   asks the sources for new menus every hour and when canteens open
//	menu      the menu data model and the store that keeps it (saved as data/menus.json)
//	archive   keeps the menus of past days (data/archive/)
//	photos    shrinks and caches dish photos
//	ascii     draws them as ASCII art, for the hidden Informatiker mode
//	web       the website itself
//	chains    keeps the sync chains, each encrypted by its devices (data/sync/)
//	stats     receives the anonymous usage reports
//	puzzle    the proof of work that a usage report and a new sync chain cost
//	monitor   counts requests, load, refreshes and photo downloads for the admin page
//	          (saved as data/monitor.json)
//	admin     the admin page
//	backup    keeps encrypted copies of the data in a storage service, and restores them
//	script    joins the parts of app.js and admin.js
//
// Configuration comes from environment variables, all optional:
//
//	ADDR          where to listen (default ":8080")
//	DATA_DIR      where menus and photo thumbnails are kept (default "./data")
//	DOMAIN        the public domain, e.g. "mensa.miszori.dev", for absolute links in link
//	              previews (default: the address of each request)
//	CF_ACCESS_TEAM, CF_ACCESS_AUD
//	              the Cloudflare Access team ("myteam") and the Audience tag of the application
//	              that guards /admin. Without both, there is no admin page.
//	ADMIN_DEV     "1" serves /admin without any login, for local development; only when
//	              DOMAIN is unset or "localhost"
//	BACKUP_BUCKET, BACKUP_ACCESS_KEY_ID, BACKUP_SECRET_ACCESS_KEY, BACKUP_ENCRYPTION_KEY
//	              where the nightly backups go and what they are encrypted with (see package
//	              backup). Without them, there are none.
//	STATS         "on" makes the page send its anonymous daily usage report (see package
//	              stats) and offer the setting to turn it off. Off by default: turn it on
//	              once the privacy policy describes it.
//
// The release version is in the file VERSION (e.g. "1.0.0"), embedded at build time; each
// release is tagged with it on GitHub (v1.0.0). It is logged at start and shown by /healthz.
//
// "mensaplan healthcheck" asks a running instance whether it is up and prints its status,
// including sources whose menus are stale (used by Docker, whose minimal image has no curl).
package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // include the time zone database, so Europe/Zurich works in any container

	"mensaplan/internal/admin"
	"mensaplan/internal/archive"
	"mensaplan/internal/ascii"
	"mensaplan/internal/backup"
	"mensaplan/internal/catalog"
	"mensaplan/internal/chains"
	"mensaplan/internal/eth"
	"mensaplan/internal/food2050"
	"mensaplan/internal/menu"
	"mensaplan/internal/monitor"
	"mensaplan/internal/photos"
	"mensaplan/internal/refresh"
	"mensaplan/internal/stats"
	"mensaplan/internal/sv"
	"mensaplan/internal/web"
)

//go:embed VERSION
var version string

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		if err := healthcheck(env("ADDR", ":8080")); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	zurich, err := time.LoadLocation("Europe/Zurich")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	dataDir := env("DATA_DIR", "./data")
	// Warnings and errors are also saved, to read them after a restart, and the latest are kept
	// in memory, for the admin page.
	console := slog.NewTextHandler(os.Stderr, nil)
	saved := &monitor.LogFiles{Dir: filepath.Join(dataDir, "logs"), Zone: zurich, Log: slog.New(console)}
	logs := monitor.NewLogRing(slog.NewMultiHandler(console, saved.Handler()))
	log := slog.New(logs)
	if err := run(log, logs, saved, dataDir, zurich); err != nil {
		log.Error("stopped", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger, logs *monitor.LogRing, saved *monitor.LogFiles, dataDir string, zurich *time.Location) error {
	addr := env("ADDR", ":8080")
	cat, err := catalog.Load()
	if err != nil {
		return err
	}
	// A restore asked for on the admin page ends here, before any of its files is opened.
	restored, restoreErr := backup.Apply(dataDir, zurich)
	if restoreErr != nil {
		log.Error("restoring a backup failed, the next start goes on with it", "files", restored, "err", restoreErr)
	} else if restored > 0 {
		log.Info("backup restored", "files", restored)
	}

	store, err := menu.Open(filepath.Join(dataDir, "menus.json"))
	if err != nil {
		return err
	}
	if moved := store.Moved(); moved != "" {
		log.Error("menus.json could not be read: moved it aside and started without menus", "moved", moved)
	}

	allergens, err := menu.OpenAllergenNames(filepath.Join(dataDir, "allergens.json"))
	if err != nil {
		return err
	}
	if moved := allergens.Moved(); moved != "" {
		log.Error("allergens.json could not be read: moved it aside, so its allergens have to be decided on again", "moved", moved)
	}

	mon, err := monitor.Open(filepath.Join(dataDir, "monitor.json"), zurich)
	if err != nil {
		return err
	}
	mon.Log, mon.Logs, mon.LogFiles = log, logs, saved
	if moved := mon.Moved(); moved != "" {
		log.Error("monitor.json could not be read: moved it aside and started without history", "moved", moved)
	}

	client := &http.Client{Timeout: 30 * time.Second}
	ethClient := eth.New(client, eth.BaseURL)

	// Stop cleanly on Ctrl-C or when Docker stops the container.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	photoHandler := &photos.Handler{
		Dir: filepath.Join(dataDir, "photos"), Lookup: store.PhotoURL, HTTP: client,
		Allowed:     []string{eth.BaseURL + "/images/", food2050.PhotoURL},
		LogoSources: []string{eth.BaseURL + "/images/"},
		Log:         log,
		Count:       mon.CountPhoto,
	}
	// The photos of the hidden Informatiker mode, drawn as ASCII art in the background (DrawASCII).
	photoHandler.ASCII = ascii.Draw
	photoHandler.Measure()

	// The menus of past days; what they served marks the dishes new on the menus.
	past := &archive.Archive{Dir: filepath.Join(dataDir, "archive")}
	if err := past.Load(); err != nil {
		log.Error("reading the archive failed: no dish is marked new", "err", err)
	}

	food2050Client := food2050.New(client)
	food2050Client.Log = log

	// Menus are refreshed in the background; the site serves what the store has meanwhile.
	refresher := &refresh.Refresher{
		Catalog: cat, Store: store, Zone: zurich, Log: log,
		ETH: ethClient, SV: sv.New(client), Food2050: food2050Client, Photos: photoHandler, Monitor: mon,
		Archive: past, Allergens: allergens,
	}
	photoHandler.Gone = refresher.PhotoGone
	go photoHandler.DrawASCII(ctx)
	refreshDone := make(chan struct{})
	go func() {
		refresher.Run(ctx)
		close(refreshDone)
	}()
	monitorDone := make(chan struct{})
	go func() {
		mon.Run(ctx) // saves its data once more when ctx is cancelled
		close(monitorDone)
	}()

	site := &web.Server{
		Catalog: cat, Store: store, Allergens: allergens, Zone: zurich, Log: log, Photos: photoHandler,
		Domain: os.Getenv("DOMAIN"), Release: strings.TrimSpace(version), History: past,
		// Menus count as stale after six missed hourly refreshes.
		StaleAfter: 6 * time.Hour,
	}
	if os.Getenv("STATS") == "on" {
		reports := &stats.Handler{Count: mon.CountUsage, Normal: func() int { return mon.BusiestUsage(7) }, Place: web.ErrorPlace}
		mon.SetPuzzle(reports.Difficulty)
		site.Stats = reports
		log.Info("anonymous usage reports on")
	}
	chainsHandler, err := chains.Open(filepath.Join(dataDir, "sync"), log)
	if err != nil {
		return err
	}
	chainsHandler.Opened = mon.CountSyncOpened
	mon.SetSyncChains(chainsHandler.Count)
	mon.SetStorageDir(dataDir)
	go chainsHandler.Run(ctx)
	site.Sync = chainsHandler
	backups := openBackups(log, dataDir, zurich)
	if backups != nil {
		backups.Restart = stop // Docker starts the server again
		if restored > 0 || restoreErr != nil {
			backups.Restored(restored, restoreErr)
		}
		go backups.Run(ctx)
	}
	site.Admin = adminPage(log, client, &admin.Page{
		Monitor: mon, Photos: photoHandler, Store: store, Allergens: allergens, Catalog: cat, Zone: zurich,
		Release: site.Release, StaticVersion: site.StaticVersion(), StaleAfter: site.StaleAfter, Log: log,
		Fetcher: refresher, Archive: past, CodeLine: web.CodeLine, Backups: backups,
		Restart: stop, Started: time.Now(),
	})
	server := &http.Server{
		Addr: addr, Handler: mon.Middleware(site.Handler()),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      60 * time.Second, // a photo's first request downloads it (up to 30s), and chains.WaitFor
		IdleTimeout:       2 * time.Minute,
		// The site reads no cookies or other large headers; Go's default allows 1 MB.
		MaxHeaderBytes: 32 << 10,
		// A request that crashed is logged like any other error, so it is saved too.
		ErrorLog: slog.NewLogLogger(logs, slog.LevelError),
	}

	// On Ctrl-C or "docker stop": stop accepting requests, let running ones finish (up to
	// 5 seconds; Docker waits 10 before killing), and let a running refresh save its work.
	shutdownDone := make(chan struct{})
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
		close(shutdownDone)
	}()

	log.Info("Mensaplan Zürich listening", "version", strings.TrimSpace(version), "addr", addr, "data", dataDir)
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	// ListenAndServe returns as soon as shutting down starts; wait for it to finish.
	<-shutdownDone
	select {
	case <-refreshDone:
	case <-time.After(3 * time.Second):
		log.Warn("refresh still running at shutdown")
	}
	<-monitorDone
	log.Info("stopped")
	return nil
}

// adminPage returns the admin page behind Cloudflare Access when that is configured, without
// any login for local development (ADMIN_DEV=1 on localhost), or nil: no admin page.
func adminPage(log *slog.Logger, client *http.Client, page *admin.Page) http.Handler {
	team, aud := os.Getenv("CF_ACCESS_TEAM"), os.Getenv("CF_ACCESS_AUD")
	domain := os.Getenv("DOMAIN")
	switch {
	case team != "" && aud != "":
		page.Access = admin.NewAccess(team, aud, client)
		log.Info("admin page on, behind Cloudflare Access", "team", page.Access.TeamDomain)
		return page
	case os.Getenv("ADMIN_DEV") == "1" && (domain == "" || domain == "localhost"):
		log.Warn("admin page on WITHOUT login (ADMIN_DEV=1), for local development only")
		return page
	case team != "" || aud != "":
		log.Error("admin page off: set both CF_ACCESS_TEAM and CF_ACCESS_AUD")
	}
	return nil
}

// openBackups returns what makes the backups of dataDir, or nil where they aren't set up.
func openBackups(log *slog.Logger, dataDir string, zone *time.Location) *backup.Service {
	address, id, secret := os.Getenv("BACKUP_BUCKET"), os.Getenv("BACKUP_ACCESS_KEY_ID"), os.Getenv("BACKUP_SECRET_ACCESS_KEY")
	key := os.Getenv("BACKUP_ENCRYPTION_KEY")
	if address == "" && id == "" && secret == "" && key == "" {
		return nil
	}
	bucket, err := backup.NewBucket(address, id, secret)
	parsed, keyErr := backup.ParseKey(key)
	if err := errors.Join(err, keyErr); err != nil {
		log.Error("backups off: check the BACKUP_ settings in .env", "err", err)
		return nil
	}
	log.Info("backups on, every night")
	return &backup.Service{Dir: dataDir, Storage: bucket, Key: parsed, Zone: zone, Log: log}
}

// healthcheck succeeds if the server listening on addr answers /healthz.
func healthcheck(addr string) error {
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(os.Stdout, resp.Body) // the status: last refreshes and stale sources
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz: %s", resp.Status)
	}
	return nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
