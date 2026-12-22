package stats

import (
	"time"

	"mensaplan/internal/puzzle"
)

// Before it counts a report, the server has the browser solve a puzzle (see package puzzle):
// the reports carry no identifier, so this is what makes sending many made-up ones cost
// something. GET /api/stats/challenge hands out a challenge; the report brings it back with
// the nonce that solves it, worked out once a day while the visitor looks at the menus.
//
//   - The puzzle gets harder, one bit (twice the work) at a time, when reports come in faster
//     than usual (see difficulty): made-up reports then cost ever more. Only reports that were
//     counted, each one a solved puzzle, make it harder.
//   - It never gets harder than MaxBits: the page skips the day's report rather than work on
//     a harder one (or longer than a few seconds), so however many reports someone sends, no
//     phone works hard for them. Real reports may then be missing while that lasts.

const (
	// BaseBits is the puzzle's zero bits as long as reports come at the usual pace.
	BaseBits = puzzle.BaseBits
	// MaxBits is the hardest puzzle handed out, 4 times the work of BaseBits: a few seconds on
	// an average phone, which the page gives up on after 10.
	MaxBits = BaseBits + 2
	// minNormal is the fewest reports in 10 minutes that count as usual, so that the puzzle
	// doesn't get harder while the site is young or after a quiet week.
	minNormal = 30
)

// challenge hands out a new challenge with the current difficulty.
func (h *Handler) challenge(now time.Time) (token string, zeros int) {
	h.mu.Lock()
	zeros = h.difficulty(now)
	h.mu.Unlock()
	return h.puzzles.New(now, zeros), zeros
}

// Difficulty is the zero bits a puzzle handed out now has.
func (h *Handler) Difficulty() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.difficulty(h.time())
}

// difficulty is the puzzle's zero bits now: BaseBits, and one more for each doubling of the
// reports counted in the last 10 minutes over what is usual, up to MaxBits. Usual is twice the
// most there have been in 10 minutes on the last days (Normal), at least minNormal. h.mu must
// be held.
func (h *Handler) difficulty(now time.Time) int {
	h.rotate(now)
	slot := now.Truncate(10 * time.Minute)
	// The reports of the last 10 minutes: this slot's, and the part of the last one's that
	// falls into them.
	past := 1 - float64(now.Sub(slot))/float64(10*time.Minute)
	recent := float64(h.counted) + float64(h.countedBefore)*past
	normal := minNormal
	if h.Normal != nil {
		normal = max(normal, 2*h.Normal())
	}
	base := BaseBits
	if h.Bits > 0 {
		base = h.Bits
	}
	zeros := base
	for limit := float64(normal); recent > limit && zeros < base+MaxBits-BaseBits; limit *= 2 {
		zeros++
	}
	return zeros
}

// rotate starts a new 10-minute slot of counted reports when now is in one. h.mu must be held.
func (h *Handler) rotate(now time.Time) {
	slot := now.Truncate(10 * time.Minute)
	switch {
	case slot.Equal(h.slot):
		return
	case slot.Sub(h.slot) == 10*time.Minute:
		h.countedBefore = h.counted
	default:
		h.countedBefore = 0
	}
	h.slot, h.counted = slot, 0
}
