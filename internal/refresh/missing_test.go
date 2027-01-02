package refresh

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"mensaplan/internal/catalog"
)

// menus answers as the sources do, each day of the current week with the same dish: by path for the
// pages of FOOD2050, by facility for ETH. What isn't in it is an empty page, or left out by ETH.
type menus struct {
	food2050 map[string]string
	eth      map[int]string
}

func (m *menus) RoundTrip(req *http.Request) (*http.Response, error) {
	monday := time.Now()
	for monday.Weekday() != time.Monday {
		monday = monday.AddDate(0, 0, -1)
	}
	var body string
	if req.URL.Path == "/weeklyrotas" {
		var rotas, days []string
		for facility, dish := range m.eth {
			days = nil
			for day := 1; day <= 7; day++ {
				days = append(days, fmt.Sprintf(`{"day-of-week-code":%d,"opening-hour-array":[{"meal-time-array":[{"name":"Lunch","line-array":[{"name":"HOME","meal":{"line-id":1,"name":%q}}]}]}]}`, day, dish))
			}
			rotas = append(rotas, fmt.Sprintf(`{"facility-id":%d,"valid-from":%q,"valid-to":%q,"day-of-week-array":[%s]}`, facility, monday.Format(time.DateOnly), monday.AddDate(0, 0, 6).Format(time.DateOnly), strings.Join(days, ",")))
		}
		body = `{"weekly-rota-array":[` + strings.Join(rotas, ",") + `]}`
	} else {
		var rows strings.Builder
		if dish := m.food2050[req.URL.Path]; dish != "" {
			for i := range 7 {
				fmt.Fprintf(&rows, `%d:{"__typename":"OutletMenuChannelCalendarRangeDay","from":{"dateLocal":"%sT00:00:00"},"menuItems":[{"id":"%d","served":{"name":%q}}]}`+"\n", i+1, monday.AddDate(0, 0, i).Format(time.DateOnly), i, dish)
			}
		} else {
			rows.WriteString("1:{}\n")
		}
		row, _ := json.Marshal([]any{1, rows.String()})
		body = "<script>self.__next_f.push(" + string(row) + ")</script>"
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
}

// Menus that suddenly are missing at their source stay for missingFor, those of today and after;
// what else there is of the canteen is updated meanwhile.
func TestMissingMenus(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := newTestRefresher(t, nil)
		var logs bytes.Buffer
		r.Log = slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
		page := func(meal string) catalog.Food2050Page {
			return catalog.Food2050Page{URL: "https://app.food2050.ch/" + meal, Meal: meal}
		}
		r.Catalog = &catalog.Catalog{Canteens: []catalog.Canteen{
			{ID: "uzh", Lunch: "11:00-14:00", Dinner: "17:00-19:00", Food2050: []catalog.Food2050Page{page("lunch"), page("dinner")}},
			{ID: "one", ETH: 1, Lunch: "11:00-14:00"}, {ID: "two", ETH: 2, Lunch: "11:00-14:00"},
		}}
		time.Sleep(time.Until(time.Date(2026, 10, 28, 8, 30, 0, 0, r.Zone))) // a Wednesday
		site := &menus{food2050: map[string]string{"/lunch": "Soup", "/dinner": "Pizza"}, eth: map[int]string{1: "Curry", 2: "Rice"}}
		r.read(site.RoundTrip)
		// What each day has, as "uzh's lunch, uzh's dinner, one's lunch, two's lunch".
		served := func(date string) string {
			name := func(canteen string, dinner bool) string {
				day := r.Store.On(date)[canteen]
				meal := day.Lunch
				if dinner {
					meal = day.Dinner
				}
				if len(meal.Dishes) == 0 {
					return "-"
				}
				return meal.Dishes[0].Name.DE
			}
			return strings.Join([]string{name("uzh", false), name("uzh", true), name("one", false), name("two", false)}, " ")
		}
		check := func(when, yesterday, today string) {
			t.Helper()
			r.Once(context.Background())
			if got := served("2026-10-27"); got != yesterday {
				t.Errorf("%s: %q yesterday, want %q; log:\n%s", when, got, yesterday, logs.String())
			}
			if got := served("2026-10-28"); got != today {
				t.Errorf("%s: %q today, want %q; log:\n%s", when, got, today, logs.String())
			}
		}
		check("at first", "Soup Pizza Curry Rice", "Soup Pizza Curry Rice")
		if logs.Len() > 0 {
			t.Fatalf("warnings at first:\n%s", logs.String())
		}
		first := r.Store.Updated()["food2050"]

		site.food2050 = map[string]string{"/lunch": "Stew"}
		site.eth = map[int]string{1: "Dal"}
		time.Sleep(time.Hour)
		check("just missing", "Stew Pizza Dal Rice", "Stew Pizza Dal Rice")
		for _, want := range []string{"canteen=uzh meal=dinner week=2026-10-26", "canteens=[two]"} {
			if !strings.Contains(logs.String(), want) {
				t.Errorf("no warning with %q; log:\n%s", want, logs.String())
			}
		}
		if !r.Store.Updated()["food2050"].Equal(first) {
			t.Error("FOOD2050 counts as updated although a page is missing its dishes")
		}
		time.Sleep(missingFor - time.Minute)
		check("nearly for long", "Stew Pizza Dal Rice", "Stew Pizza Dal Rice")
		logs.Reset()
		time.Sleep(time.Minute)
		check("for long", "Stew Pizza Dal Rice", "Stew - Dal -")
		if strings.Contains(logs.String(), "suddenly") {
			t.Errorf("still a warning:\n%s", logs.String())
		}
		if r.Store.Updated()["food2050"].Equal(first) {
			t.Error("FOOD2050 doesn't count as updated once the page has been empty for long")
		}

		site.food2050["/dinner"], site.eth[2] = "Pasta", "Ramen"
		time.Sleep(time.Hour)
		check("back", "Stew Pasta Dal Ramen", "Stew Pasta Dal Ramen")
		delete(site.food2050, "/dinner")
		delete(site.eth, 2)
		time.Sleep(time.Hour)
		check("missing again", "Stew Pasta Dal Ramen", "Stew Pasta Dal Ramen")
	})
}
