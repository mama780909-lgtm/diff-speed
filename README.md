# diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/mama780909-lgtm/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/mama780909-lgtm/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` exports `run(input)`, which returns for every `{ old, new }` exactly the patch string makefun-diff 1.0.0 returns — byte for byte — and `main.ts`, the harness driver, reads the cases from `/input/cases.json` and writes the answers to `/output/answers.json`.

The speed comes from doing the same search with cheaper machinery, not from changing the answer:

- Lines are interned to integer ids once per process (a line that ends its text without a newline gets the complement of its id), so every comparison in the search is one integer compare.
- Myers's greedy search keeps only the furthest point per diagonal per edit depth, in flat `Int32Array` snapshots — no per-path objects, no linked lists. The forward pass applies makefun-diff's candidate rule verbatim (same validity conditions, same deletion-on-a-tie break), and a backtrack over the snapshots re-derives the very path the forward pass chose, so the edit script is identical, not merely equally short.
- The patch is assembled from the split line parts directly, with the reference's hunking arithmetic.

Verified byte-identical to makefun-diff 1.0.0 on the kit's practice set, on fresh generator draws, and on thousands of fuzz cases (empty texts, CRLF, missing final newlines, repeated-line runs, moved blocks); measured about 3–4× faster than the house baseline on the practice set.

## Run it

```sh
node main.ts   # with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, or /input and /output in the harness
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
