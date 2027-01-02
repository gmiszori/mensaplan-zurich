package puzzle

import (
	"encoding/hex"
	"testing"
	"time"
)

func TestPuzzles(t *testing.T) {
	var p, other Puzzles
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	token := p.New(now, 8)
	nonce := Solve(token, 8)
	if err := other.Check(token, nonce, now); err != ErrChallenge {
		t.Errorf("another server's challenge: %v", err)
	}
	wrong := []byte{0, 0, 0, 0, 0, 0, 0, 0}
	for Solves(token, wrong, 8) {
		wrong[7]++
	}
	if err := p.Check(token, hex.EncodeToString(wrong), now); err != ErrUnsolved {
		t.Errorf("unsolved: %v", err)
	}
	if err := p.Check(token, nonce, now); err != nil {
		t.Errorf("solved: %v", err)
	}
	if err := p.Check(token, nonce, now); err != ErrUsed {
		t.Errorf("used again: %v", err)
	}
	// Line breaks, which decoding skips, don't make another challenge of it.
	for _, broken := range []string{token + "\n", token[:10] + "\r\n" + token[10:]} {
		if err := p.Check(broken, Solve(broken, 8), now); err != ErrChallenge {
			t.Errorf("used again with a line break: %v", err)
		}
	}
	late := p.New(now, 8)
	if err := p.Check(late, Solve(late, 8), now.Add(Life+time.Second)); err != ErrChallenge {
		t.Errorf("too old: %v", err)
	}
	if err := p.Check("not a token", nonce, now); err != ErrChallenge {
		t.Errorf("garbage: %v", err)
	}
}
