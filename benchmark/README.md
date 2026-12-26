# Benchmark

A published, synthetic, reproducible corpus — regression evidence, not a
claim about every real-world input. Cases live in [`cases.json`](cases.json);
each defect case names the code(s) that must be reported, and each clean
case must produce no findings at all.

```bash
node benchmark/run.mjs          # print metrics, exit 1 on any miss
node benchmark/run.mjs --write  # also refresh results.json
```

Current snapshot: **42 cases (33 defect, 9 clean),
TP 33 / FN 0 / FP 0 / TN 9,
precision 1.00, recall 1.00, F1 1.00**
on this corpus. It is small and hand-written by the maintainer, so a perfect
score mostly proves the rules do what they claim on cases like these.
False positives and false negatives from real inputs are the most useful
contributions: open an issue with the smallest synthetic snippet that
reproduces one (never paste a real secret or private prompt/output).
