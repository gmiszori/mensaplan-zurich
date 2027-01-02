// Solves the puzzle the server sets before it counts a usage report (see sendStats in app.js
// and package stats) or creates a sync chain (see createChain in sync.js), in a worker of its own, so the page never waits for it.
//
// The puzzle: find a nonce (8 bytes) for which SHA-256(seed || nonce) starts with `bits` zero
// bits, where seed is SHA-256 of the challenge. Finding one takes 2^bits tries on average;
// checking it, one. seed || nonce is 40 bytes, so each try hashes a single block of 64, whose
// first 8 words (the seed) never change: the 8 rounds they go into are worked out once. This
// is SHA-256 written out rather than crypto.subtle, which costs more per call than the hash
// itself: a phone solves the same puzzle several times faster this way.
//
// Message in: { seed: Uint8Array(32), bits, until } (until: Date.now() to give up at).
// Message out: { nonce: '16 hex digits' }, or { nonce: null } when time was up.
'use strict';

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const H0 = 0x6a09e667 | 0;

// solve returns the nonce as [high, low] 32-bit words, or null once Date.now() passes until.
function solve(seed, bits, until) {
  const W = new Int32Array(64);
  for (let i = 0; i < 8; i++) {
    W[i] = (seed[4 * i] << 24) | (seed[4 * i + 1] << 16) | (seed[4 * i + 2] << 8) | seed[4 * i + 3];
  }
  W[10] = 0x80000000 | 0; // the padding: a 1 bit after the 40 bytes,
  W[15] = 320; // and their length in bits
  // The first 8 rounds, which only the seed goes into.
  let a = H0; let b = 0xbb67ae85 | 0; let c = 0x3c6ef372; let d = 0xa54ff53a | 0;
  let e = 0x510e527f; let f = 0x9b05688c | 0; let g = 0x1f83d9ab; let h = 0x5be0cd19;
  for (let i = 0; i < 8; i++) {
    const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)))
      + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)))
      + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  const mid = [a, b, c, d, e, f, g, h];
  const high = crypto.getRandomValues(new Int32Array(1))[0]; // where this browser starts
  W[8] = high;
  for (let low = 0; low < 0x100000000; low++) {
    if ((low & 0xffff) === 0 && Date.now() > until) return null;
    W[9] = low | 0;
    for (let i = 16; i < 64; i++) {
      const x = W[i - 15];
      const y = W[i - 2];
      W[i] = (W[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 7]
        + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    [a, b, c, d, e, f, g, h] = mid;
    for (let i = 8; i < 64; i++) {
      const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)))
        + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)))
        + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    // The hash's first word; only it is needed, as bits is at most 32.
    if (Math.clz32((H0 + a) | 0) >= bits) return [high, low];
  }
  return null;
}

const hex = (word) => (word >>> 0).toString(16).padStart(8, '0');

self.addEventListener('message', (e) => {
  const { seed, bits, until } = e.data || {};
  const nonce = seed instanceof Uint8Array && seed.length === 32 && bits >= 0 && bits <= 32
    ? solve(seed, bits, until) : null;
  self.postMessage({ nonce: nonce && hex(nonce[0]) + hex(nonce[1]) });
});
