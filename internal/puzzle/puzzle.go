// Package puzzle hands out puzzles (proof of work) that a browser solves before the server does
// something for it that has no other cost: counting a usage report (package stats), setting up
// a sync chain (package chains). Whoever wants to do that many times has to do the work as
// often.
//
// A challenge is a token; the answer is a nonce for which SHA-256(SHA-256(token) || nonce)
// starts with the token's number of zero bits. The page solves it in a worker (static/pow.js),
// in about a second on an average phone at BaseBits.
//
//   - Each challenge counts once and for Life, so one solution can't be sent again, and none
//     can be worked out ahead. It is signed with a key that exists only in memory, so the
//     server keeps nothing for a challenge it hands out: asking for many costs it nothing.
//   - A challenge is random: it says nothing about who asked for it.
package puzzle

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/bits"
	"sync"
	"time"
)

const (
	// BaseBits is the usual puzzle's zero bits: about 2 million tries, 0.35 s on a recent
	// laptop and an estimated 0.7-1 s on an average phone (static/pow.js tries 2-3 million a
	// second there).
	BaseBits = 21
	// Life is how long a challenge can be used.
	Life = 10 * time.Minute
)

const (
	version     = 1
	payloadSize = 1 + 8 + 1 + 16 // version, issued (Unix seconds), bits, random
	macSize     = 16
)

var (
	ErrChallenge = errors.New("not a challenge of this server, or too old")
	ErrUsed      = errors.New("challenge used already")
	ErrUnsolved  = errors.New("puzzle not solved")
)

// Puzzles hands out challenges and checks their solutions. The zero value is ready to use.
type Puzzles struct {
	mu     sync.Mutex
	key    []byte
	used   map[string]time.Time // challenges used, until they are too old anyway
	pruned time.Time
}

// New hands out a challenge with the given zero bits.
func (p *Puzzles) New(now time.Time, zeros int) string {
	p.mu.Lock()
	key := p.signingKey()
	p.mu.Unlock()
	payload := make([]byte, payloadSize, payloadSize+macSize)
	payload[0] = version
	binary.BigEndian.PutUint64(payload[1:9], uint64(now.Unix()))
	payload[9] = byte(zeros)
	_, _ = rand.Read(payload[10:])
	return base64.RawURLEncoding.EncodeToString(append(payload, sign(key, payload)...))
}

// Check makes sure token is a challenge of this server, unused and not too old, and nonce (16
// hex digits) solves it. It then marks the challenge used.
func (p *Puzzles) Check(token, nonce string, now time.Time) error {
	// Decoding skips line breaks, so without its length checked, one challenge with breaks added
	// in other places would count as many.
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || len(raw) != payloadSize+macSize || len(token) != base64.RawURLEncoding.EncodedLen(len(raw)) || raw[0] != version {
		return ErrChallenge
	}
	payload := raw[:payloadSize]
	p.mu.Lock()
	defer p.mu.Unlock()
	if !hmac.Equal(raw[payloadSize:], sign(p.signingKey(), payload)) {
		return ErrChallenge
	}
	issued := time.Unix(int64(binary.BigEndian.Uint64(payload[1:9])), 0)
	if now.Sub(issued) > Life || issued.After(now.Add(time.Minute)) {
		return ErrChallenge
	}
	if _, ok := p.used[token]; ok {
		return ErrUsed
	}
	n, err := hex.DecodeString(nonce)
	if err != nil || len(n) != 8 || !Solves(token, n, int(payload[9])) {
		return ErrUnsolved
	}
	p.forgetUsed(now)
	p.used[token] = issued.Add(Life)
	return nil
}

// Solves reports whether nonce solves the puzzle of token with the given zero bits.
func Solves(token string, nonce []byte, zeros int) bool {
	seed := sha256.Sum256([]byte(token))
	sum := sha256.Sum256(append(seed[:], nonce...))
	return zeros <= 32 && bits.LeadingZeros32(binary.BigEndian.Uint32(sum[:4])) >= zeros
}

// Solve finds a nonce for token, as static/pow.js does: for tests, with few zero bits.
func Solve(token string, zeros int) string {
	nonce := make([]byte, 8)
	for i := uint64(0); ; i++ {
		binary.BigEndian.PutUint64(nonce, i)
		if Solves(token, nonce, zeros) {
			return hex.EncodeToString(nonce)
		}
	}
}

// forgetUsed drops the used challenges that are too old to be used anyway, at most once a
// minute. p.mu must be held.
func (p *Puzzles) forgetUsed(now time.Time) {
	if p.used == nil {
		p.used = map[string]time.Time{}
	}
	if now.Sub(p.pruned) < time.Minute {
		return
	}
	p.pruned = now
	for token, until := range p.used {
		if now.After(until) {
			delete(p.used, token)
		}
	}
}

// signingKey is the key challenges are signed with, made at the first use. A restart makes a
// new one: the challenges handed out before can't be used then, and the pages ask again. p.mu
// must be held.
func (p *Puzzles) signingKey() []byte {
	if p.key == nil {
		p.key = make([]byte, 32)
		_, _ = rand.Read(p.key)
	}
	return p.key
}

func sign(key, payload []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(payload)
	return mac.Sum(nil)[:macSize]
}
