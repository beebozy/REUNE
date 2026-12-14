// Deterministic pseudo-QR renderer for ticket passes.
//
// This is intentionally NOT a spec-compliant QR encoder. It produces a stable,
// scannable-looking matrix so the ticket wallet has a realistic visual. Real
// admission uses the opaque ticket `code` (typed or scanned by the in-app
// scanner); swap this module for a proper QR encoder when hardware scanning is
// integrated.

import { hashString } from "./format";

export const QR_SIZE = 33;

function prng(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0xffffffff;
  };
}

export function qrMatrix(payload: string, size = QR_SIZE): boolean[][] {
  const matrix: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );
  const reserved: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );

  const set = (x: number, y: number, value: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    matrix[y][x] = value;
    reserved[y][x] = true;
  };

  const finder = (ox: number, oy: number) => {
    // Reserve the finder plus its one-module separator.
    for (let y = -1; y <= 7; y += 1) {
      for (let x = -1; x <= 7; x += 1) {
        const px = ox + x;
        const py = oy + y;
        if (px < 0 || py < 0 || px >= size || py >= size) continue;
        reserved[py][px] = true;
        matrix[py][px] = false;
      }
    }
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const edge = x === 0 || y === 0 || x === 6 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        set(ox + x, oy + y, edge || core);
      }
    }
  };

  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);

  // Timing patterns.
  for (let i = 8; i < size - 8; i += 1) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }

  // Alignment marker near the bottom-right.
  const ax = size - 9;
  const ay = size - 9;
  for (let y = -2; y <= 2; y += 1) {
    for (let x = -2; x <= 2; x += 1) {
      const ring = Math.max(Math.abs(x), Math.abs(y));
      set(ax + x, ay + y, ring === 2 || ring === 0);
    }
  }

  const random = prng(hashString(payload));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (reserved[y][x]) continue;
      matrix[y][x] = random() > 0.5;
    }
  }

  return matrix;
}
