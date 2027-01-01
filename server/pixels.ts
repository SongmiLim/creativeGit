// How much of a result differs from the picture it should have kept. Plain arithmetic, no AI: free,
// immediate, and the same answer every time. It cannot tell what an object is or which way it faces.
// Nothing here depends on the subject: the largest change in one place is taken to be what the request
// asked for, however big, and the rest should be as it was. So a change that is itself in one place, such as a
// shadow over half the picture, goes unnoticed here. That is why the judges look at the same criteria.
import { inflateSync } from "node:zlib";

const COLUMNS = 64; // both pictures are averaged down to this, so that noise and tiny shifts do not count
const VISIBLE = 0.05; // share of the largest possible color distance from which a cell counts as changed
const STRONG = 0.1; // the same for the cells that make up the requested change
const EDGE = 2; // cells around it that are left out too: soft shadows and blended borders
const MAX_SIDE = 2048;

type Picture = { width: number; height: number; channels: number; data: Uint8Array };

/** How much changed outside the largest single change, in percent, or null if the two cannot be compared. */
export function changedArea(original: Uint8Array, result: Uint8Array): number | null {
  const a = decodePng(original);
  const b = decodePng(result);
  if (!a || !b || Math.abs((a.width / a.height) / (b.width / b.height) - 1) > 0.02) return null;
  const rows = Math.max(1, Math.round((COLUMNS * a.height) / a.width));
  const before = cells(a, rows);
  const after = cells(b, rows);
  const distance = Array.from({ length: COLUMNS * rows }, (_, i) => Math.hypot(...[0, 1, 2].map((c) => before[i * 3 + c]! - after[i * 3 + c]!)) / Math.hypot(255, 255, 255));
  const requested = new Set(largestChange(distance, rows).flatMap((cell) => around(cell, rows, EDGE)));
  const rest = distance.filter((_, cell) => !requested.has(cell));
  return rest.length ? Math.round((rest.filter((d) => d > VISIBLE).length / rest.length) * 100) : 100;
}

/** The cells within `reach` of one cell, itself included. */
function around(cell: number, rows: number, reach: number): number[] {
  const [row, column] = [Math.floor(cell / COLUMNS), cell % COLUMNS];
  const out: number[] = [];
  for (let y = Math.max(0, row - reach); y <= Math.min(rows - 1, row + reach); y++) {
    for (let x = Math.max(0, column - reach); x <= Math.min(COLUMNS - 1, column + reach); x++) out.push(y * COLUMNS + x);
  }
  return out;
}

/** The largest group of touching cells that changed strongly. */
function largestChange(distance: number[], rows: number): number[] {
  const seen = new Set<number>();
  let largest: number[] = [];
  for (let start = 0; start < distance.length; start++) {
    if (seen.has(start) || distance[start]! <= STRONG) continue;
    const group = [start];
    seen.add(start);
    for (let i = 0; i < group.length; i++) {
      for (const next of around(group[i]!, rows, 1)) {
        if (seen.has(next) || distance[next]! <= STRONG) continue;
        seen.add(next);
        group.push(next);
      }
    }
    if (group.length > largest.length) largest = group;
  }
  return largest;
}

function cells({ width, height, channels, data }: Picture, rows: number): Float64Array {
  const out = new Float64Array(COLUMNS * rows * 3);
  for (let row = 0; row < rows; row++) {
    const top = Math.floor((row * height) / rows);
    const bottom = Math.max(top + 1, Math.floor(((row + 1) * height) / rows));
    for (let column = 0; column < COLUMNS; column++) {
      const left = Math.floor((column * width) / COLUMNS);
      const right = Math.max(left + 1, Math.floor(((column + 1) * width) / COLUMNS));
      const at = (row * COLUMNS + column) * 3;
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) for (let c = 0; c < 3; c++) out[at + c]! += data[(y * width + x) * channels + c]!;
      for (let c = 0; c < 3; c++) out[at + c]! /= (bottom - top) * (right - left);
    }
  }
  return out;
}

/** Reads the PNGs that browsers write: 8 bits per channel, RGB or RGBA, not interlaced. Null for anything else. */
export function decodePng(file: Uint8Array): Picture | null {
  try {
    const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const channels = ({ 2: 3, 6: 4 } as Record<number, number>)[bytes[25]!];
    if (!channels || bytes[24] !== 8 || bytes[28] !== 0 || !width || !height || width > MAX_SIDE || height > MAX_SIDE) return null;
    const packed: Buffer[] = [];
    for (let at = 8; at + 8 <= bytes.length; ) {
      const length = bytes.readUInt32BE(at);
      if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") packed.push(bytes.subarray(at + 8, at + 8 + length));
      at += length + 12;
    }
    const line = width * channels;
    const raw = inflateSync(Buffer.concat(packed), { maxOutputLength: (line + 1) * height });
    if (raw.length !== (line + 1) * height) return null;
    const data = new Uint8Array(line * height);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (line + 1)]!;
      if (filter > 4) return null;
      for (let x = 0; x < line; x++) {
        const at = y * line + x;
        const left = x >= channels ? data[at - channels]! : 0;
        const up = y ? data[at - line]! : 0;
        const corner = y && x >= channels ? data[at - line - channels]! : 0;
        const guess = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0;
        data[at] = raw[y * (line + 1) + 1 + x]! + guess; // wraps at 256, as the format asks
      }
    }
    return { width, height, channels, data };
  } catch {
    return null;
  }
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [toLeft, toUp, toCorner] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
}
