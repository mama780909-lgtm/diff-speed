// solve.js — a faster drop-in for makefun-diff 1.0.0: run(input) returns, for { old, new },
// exactly the patch string makefun-diff 1.0.0 returns, byte for byte, in a fraction of its
// CPU time. Dependency-free ES module; main.ts (the harness driver) imports run from here.
//
// What the answer is (makefun-diff's own rule, restated from its header):
//   Lines are cut after every "\n" (a "\r" belongs to its line); a last line with no "\n" is
//   a line too, and lines are equal only as whole code units, newline included. The longest
//   common prefix of the two texts' lines is kept, then the longest common suffix of what
//   is left; between them runs Myers's greedy search: for d = 0, 1, 2, ... edits, on each
//   diagonal k = x - y the furthest point a path of d edits reaches, either one old line
//   past the best (d-1)-point on k - 1 (a deletion) or one new line past the best
//   (d-1)-point on k + 1 (an insertion), whichever reaches further into the old text, the
//   deletion when both reach the same point, no move past either text's end, no pruning of
//   edge diagonals, and after each move every run of equal lines is followed as far as it
//   goes. The first path (d ascending, then k ascending) to reach both ends is the script.
//   The patch prints a header line with the line/hunk/deleted/inserted counts, then hunks
//   of changes with up to 3 kept lines of context, runs at most 6 kept lines apart sharing
//   a hunk, each run listing its deletions before its insertions, and a "%" line after any
//   line that ends its text without a newline.
//
// How this one is faster, without changing a single answer:
//   1. Lines are interned to integer ids once per process (a line that ends its text
//      without a newline gets the bitwise complement of its id, so id equality is exactly
//      line equality). Every comparison in the search is then one integer compare.
//   2. The search keeps, per edit depth d, only the furthest x on each diagonal in an
//      Int32Array snapshot — no per-path objects, no linked lists of components. The
//      forward pass applies makefun-diff's candidate rule verbatim (same validity
//      conditions, same tie-break), records the first (d, k) that reaches both ends, and
//      a backtrack over the snapshots re-derives the very path the forward pass chose,
//      predecessor by predecessor, so the edit script — and therefore the patch — is
//      identical, not merely equally short.
//   3. The patch is assembled from the split line parts directly, with the same hunking
//      arithmetic as the reference.

/** Run kinds in the edit script: kept, deleted, inserted. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Kept lines a hunk shows before and after each change run (makefun-diff's CONTEXT). */
const CONTEXT = 3;

// ---------------------------------------------------------------- line interning

/** Line text (without its newline handling) -> a small integer id, shared across cases. */
const internTable = new Map();
let internNext = 0;

function internId(text) {
  let id = internTable.get(text);
  if (id === undefined) {
    id = internNext++;
    internTable.set(text, id);
  }
  return id;
}

/**
 * A text split into lines: `parts` are the raw pieces between "\n"s; `ids[i]` is line i's
 * interned id — for the last line, complemented when the text does not end in "\n", so two
 * lines are equal iff their ids are equal. `count` is the number of lines, `bare` whether
 * the last line has no newline.
 */
function splitLines(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const count = bare ? parts.length : last;
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const id = internId(parts[i]);
    ids[i] = bare && i === count - 1 ? ~id : id;
  }
  return { parts, ids, count, bare };
}

// ---------------------------------------------------------------- Myers's search

// The forward pass's snapshots live in one flat buffer, reused across cases: depth d's
// row starts at offset d * d (the sum of the first d odd row lengths) and holds 2d + 1
// entries, entry k + d being the furthest x a path of d edits reaches on diagonal k,
// after its run of equal lines; -1 where no path of d edits reaches that diagonal.
let snapBuf = new Int32Array(1024 * 1024);
let snapCap = 1024; // depths the buffer can hold: offsets stay valid when it grows

function snapEnsure(depth) {
  if (depth < snapCap) return;
  let cap = snapCap;
  while (depth >= cap) cap *= 2;
  const next = new Int32Array(cap * cap);
  next.set(snapBuf);
  snapBuf = next;
  snapCap = cap;
}

/**
 * The edit runs of A into B (two Int32Arrays of line ids): [{ kind, count }] in order,
 * exactly the runs makefun-diff's path-history search produces for the same two texts.
 */
function editRuns(A, B) {
  const n = A.length;
  const m = B.length;
  let buf = snapBuf;

  // Forward pass.
  let x = 0;
  while (x < n && x < m && A[x] === B[x]) x++;
  buf[0] = x;
  let depth = -1;
  let winK = 0;
  if (x === n && x === m) depth = 0;
  let prevOff = 0;
  for (let d = 1; depth < 0; d++) {
    if (d > n + m) throw new Error('makefun-diff: the search ended without reaching both ends');
    snapEnsure(d);
    buf = snapBuf;
    const off = prevOff + 2 * d - 1; // d * d
    const twoD = 2 * d;
    let winner = 0;
    let found = false;
    for (let i = 0; i <= twoD; i += 2) {
      const k = i - d;
      // The deletion candidate extends diagonal k - 1's point by one old line; it exists
      // when that point exists and has not consumed the whole old text.
      let delX = -1;
      let insX = -1;
      if (i > 0) {
        const px = buf[prevOff + i - 2];
        if (px >= 0 && px < n) delX = px + 1;
      }
      // The insertion candidate extends diagonal k + 1's point by one new line; it exists
      // when that point exists and has not consumed the whole new text.
      if (i < twoD) {
        const px = buf[prevOff + i];
        if (px >= 0 && px - (k + 1) < m) insX = px;
      }
      let cx;
      if (delX >= 0 && (insX < 0 || delX >= insX)) cx = delX;
      else if (insX >= 0) cx = insX;
      else {
        buf[off + i] = -1;
        continue;
      }
      let cy = cx - k;
      while (cx < n && cy < m && A[cx] === B[cy]) {
        cx++;
        cy++;
      }
      buf[off + i] = cx;
      if (!found && cx === n && cy === m) {
        winner = k;
        found = true;
      }
    }
    prevOff = off;
    if (found) {
      depth = d;
      winK = winner;
    }
  }

  // Backtrack: from the winning point, walk the depths down, re-applying the forward
  // candidate rule to learn which predecessor each point came from. Segments are pushed
  // last-first: the run of equal lines that ends a depth, then the edit that opened it.
  const segs = [];
  let bx = buf[depth * depth + winK + depth];
  let by = bx - winK;
  for (let d = depth; d >= 1; d--) {
    const k = bx - by;
    const prevOff = (d - 1) * (d - 1);
    const i = k + d;
    const delPx = i > 0 ? buf[prevOff + i - 2] : -1;
    const insPx = i < 2 * d ? buf[prevOff + i] : -1;
    const delOK = delPx >= 0 && delPx < n;
    const insOK = insPx >= 0 && insPx - (k + 1) < m;
    let xbs;
    let pk;
    let kind;
    if (delOK && (!insOK || delPx + 1 >= insPx)) {
      xbs = delPx + 1;
      pk = k - 1;
      kind = DELETE;
    } else {
      xbs = insPx;
      pk = k + 1;
      kind = INSERT;
    }
    const snake = bx - xbs;
    if (snake > 0) segs.push(KEEP, snake);
    segs.push(kind, 1);
    bx = buf[prevOff + pk + d - 1];
    by = bx - pk;
  }
  if (bx > 0) segs.push(KEEP, bx);

  // Reverse the segments into forward order, merging neighbours of one kind (the
  // reference merges a run of one kind split only by a zero-length run of equal lines).
  const runs = [];
  for (let s = segs.length - 2; s >= 0; s -= 2) {
    const kind = segs[s];
    const count = segs[s + 1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

/** makefun-diff 1.0.0's answer for one case's input { old, new }: its patch, as a string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = splitLines(input.old);
  const b = splitLines(input.new);
  const n = a.count;
  const m = b.count;
  const aIds = a.ids;
  const bIds = b.ids;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = editRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix));
  for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines,
  // at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let ri = 0; ri < runs.length; ri++) {
    const r = runs[ri];
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let ci = 0; ci < changes.length; ci++) {
    const c = changes[ci];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // A line as the patch writes it: the op and the line, then "%" on a line of its own
  // when the line ends its text without a newline (only a text's last line can).
  const aParts = a.parts;
  const bParts = b.parts;
  const aBare = a.bare;
  const bBare = b.bare;
  const writtenA = (op, i) => (i < n - 1 || !aBare ? `${op}${aParts[i]}\n` : `${op}${aParts[i]}\n%\n`);
  const writtenB = (op, i) => (i < m - 1 || !bBare ? `${op}${bParts[i]}\n` : `${op}${bParts[i]}\n%\n`);

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(writtenA('=', at));
      for (let i = 0; i < c.dels; i++) out.push(writtenA('-', c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(writtenB('+', c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(writtenA('=', at));
  }
  return out.join('');
}
