#!/usr/bin/env python3
"""CI performance benchmarks (spec 158, D-194): measure, compare with a checked-in baseline, update the baseline.

  perf-bench.py measure-isolates BENCH --out FILE [--runs N]       an engine's start and one run in it (test/support/bench.ts)
  perf-bench.py measure-cli JHARNESS_BIN --out FILE [--runs N]     start-up and a replayed turn (time, peak RSS)
  perf-bench.py compare --baseline FILE [--report-only] RESULTS... a Markdown table; exit 1 on a regression
  perf-bench.py update --baseline FILE [--source TEXT] RESULTS...  write the results' medians as the baseline

A metric fails when its median is over FACTOR times the baseline and more than its floor above it, or when it is
at or over the product's hard limit (with or without a baseline). Medians, because CI runners are noisy.
With --report-only a metric that fails is shown and the exit is 0: how CI runs it until the program on Bun has baselines
and limits of its own.
"""
import argparse
import json
import os
import statistics
import subprocess
import sys
import tempfile
import threading
import time

FACTOR = 1.5

# name: (what is measured, unit, floor: the least rise that counts, hard limit or None)
METRICS = {
    "startup_ms": ("Start-up to first output, `jharness --version`", "ms", 50, 2000),
    "turn_ms": ("Replayed one-step turn, start to exit", "ms", 250, None),
    "turn_rss_mb": ("Peak RSS of the replayed turn", "MB", 64, None),
    "isolate_create_ms": ("Engine start, up to the answer of an empty block", "ms", 25, 300),
    "isolate_first_ms": ("First engine in the process", "ms", 100, None),
    "isolate_run_ms": ("One run in an engine, fresh context, `api.readFile`", "ms", 25, None),
}

TIMEOUT_S = 120
REPLAY = ['{"reply":"```js\\napi.readFile(\\"a.txt\\")\\n```"}', '{"reply":"The file says hello."}']


def metric(samples):
    """The first sample on its own (it pays for cold caches), the median of the rest."""
    rest = samples[1:] or samples
    return {"median": round(statistics.median(rest), 2), "first": round(samples[0], 2), "samples": samples}


def run_once(cmd, first_byte=False):
    """Runs cmd; returns (seconds to the first stdout byte or to exit, stdout, exit code, peak RSS in MB)."""
    with tempfile.TemporaryFile() as err:
        t0 = time.perf_counter()
        p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err)
        timer = threading.Timer(TIMEOUT_S, p.kill)
        timer.start()
        try:
            head = p.stdout.read(1)
            t_first = time.perf_counter() - t0
            out = head + p.stdout.read()
            p.stdout.close()
            _, status, usage = os.wait4(p.pid, 0)
            t_exit = time.perf_counter() - t0
        finally:
            timer.cancel()
        p.returncode = os.waitstatus_to_exitcode(status)
        err.seek(0)
        if p.returncode != 0:
            raise SystemExit(f"{cmd[0]} exited {p.returncode}: {err.read().decode(errors='replace')[-2000:]}")
    # ru_maxrss is in bytes on macOS and in kilobytes on Linux.
    rss_mb = usage.ru_maxrss / (1024 * 1024) if sys.platform == "darwin" else usage.ru_maxrss / 1024
    return (t_first if first_byte else t_exit), out.decode(errors="replace"), p.returncode, rss_mb


def measure_cli(binary, runs):
    startup = []
    for _ in range(runs + 1):
        seconds, out, _, _ = run_once([binary, "--home", tempfile.gettempdir(), "--version"], first_byte=True)
        if not out.strip():
            raise SystemExit(f"{binary} --version printed nothing")
        startup.append(seconds * 1000)
    turn, rss = [], []
    for _ in range(runs + 1):
        with tempfile.TemporaryDirectory() as tmp:
            home, ws = os.path.join(tmp, "home"), os.path.join(tmp, "ws")
            os.makedirs(home)
            os.makedirs(ws)
            with open(os.path.join(ws, "a.txt"), "w", encoding="utf-8") as f:
                f.write("hello from the workspace\n")
            replay = os.path.join(tmp, "replay.jsonl")
            with open(replay, "w", encoding="utf-8") as f:
                f.write("\n".join(REPLAY) + "\n")
            seconds, out, _, mb = run_once([binary, "--home", home, "--cwd", ws, "--replay", replay, "-p", "read a.txt"])
            if "The file says hello." not in out:
                raise SystemExit(f"the replayed turn didn't finish: {out[-2000:]}")
            turn.append(seconds * 1000)
            rss.append(mb)
    return {"startup_ms": metric(startup), "turn_ms": metric(turn), "turn_rss_mb": metric(rss)}


def measure_isolates(binary, runs):
    _, out, _, _ = run_once([binary, "--bench", str(runs)])
    line = [x for x in out.splitlines() if x.startswith("{")][-1]
    bench = json.loads(line)
    create, run = bench["createMs"], bench["runMs"]
    first = metric(create)
    return {
        "isolate_create_ms": first,
        "isolate_first_ms": {"median": first["first"], "first": first["first"], "samples": create[:1]},
        "isolate_run_ms": metric(run),
    }


def load_results(paths):
    merged = {}
    for path in paths:
        with open(path, encoding="utf-8") as f:
            for name, m in json.load(f)["metrics"].items():
                if name not in METRICS:
                    raise SystemExit(f"{path}: unknown metric {name}")
                merged[name] = m
    return merged


def load_baseline(path):
    if not os.path.exists(path):
        return {"metrics": {}}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def fmt(v):
    return "" if v is None else f"{v:,.1f}"


def compare(results, baseline, baseline_path):
    """Returns (Markdown, failed)."""
    base = baseline.get("metrics", {})
    rows, failed = [], False
    for name, (label, unit, floor, limit) in METRICS.items():
        if name not in results:
            continue
        v, b = results[name]["median"], base.get(name)
        bar = None if b is None else max(b * FACTOR, b + floor)
        if limit is not None and v >= limit:
            verdict, failed = f"**fail**: at or over the {limit:,} {unit} limit", True
        elif b is None:
            verdict = "no baseline"
        elif v > bar:
            verdict, failed = f"**fail**: {v / b:.2f}× the baseline", True
        else:
            verdict = "ok"
        ratio = "" if not b else f"{v / b:.2f}×"
        limit_text = "" if limit is None else f"{limit:,}"
        rows.append(f"| {label} | {unit} | {fmt(v)} | {fmt(results[name].get('first'))} | {fmt(b)} | {ratio} "
                    f"| {fmt(bar)} | {limit_text} | {verdict} |")
    target = baseline.get("target", os.path.splitext(os.path.basename(baseline_path))[0])
    run = os.environ.get("GITHUB_RUN_ID", "RUN_ID")
    lines = [
        f"### Benchmarks, {target}",
        "",
        f"Fails when the median is over {FACTOR}× the baseline and more than the floor above it, or at the limit. "
        f"Baseline: `{baseline_path}`" + (f" ({baseline['source']})" if baseline.get("source") else "") + ".",
        "",
        "| Metric | Unit | Median | First | Baseline | Ratio | Fails above | Limit | Result |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        *rows,
        "",
        "To take these numbers as the baseline (a deliberate change, docs/testing/benchmarks.md): "
        f"`gh run download {run} -p 'perf-{target}-*' -D perf` then "
        f"`python3 scripts/perf-bench.py update --baseline {baseline_path} --source 'CI run {run}' perf/*/*.json`.",
        "",
    ]
    return "\n".join(lines), failed


def update(results, baseline_path, source):
    baseline = load_baseline(baseline_path)
    baseline.setdefault("target", os.path.splitext(os.path.basename(baseline_path))[0])
    metrics = baseline.setdefault("metrics", {})
    for name, m in results.items():
        metrics[name] = round(m["median"], 1)
    if source:
        baseline["source"] = source
    baseline = {"target": baseline["target"], **{k: v for k, v in baseline.items() if k not in ("target", "metrics")},
                "metrics": {k: metrics[k] for k in METRICS if k in metrics}}
    with open(baseline_path, "w", encoding="utf-8") as f:
        json.dump(baseline, f, indent=2)
        f.write("\n")


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, runs in (("measure-isolates", 20), ("measure-cli", 10)):
        m = sub.add_parser(name)
        m.add_argument("binary")
        m.add_argument("--out", required=True)
        m.add_argument("--runs", type=int, default=runs)
    c = sub.add_parser("compare")
    c.add_argument("--baseline", required=True)
    c.add_argument("--report-only", action="store_true")
    c.add_argument("results", nargs="+")
    u = sub.add_parser("update")
    u.add_argument("--baseline", required=True)
    u.add_argument("--source")
    u.add_argument("results", nargs="+")
    a = ap.parse_args(argv)

    if a.cmd in ("measure-isolates", "measure-cli"):
        if a.runs < 1:
            raise SystemExit("--runs must be at least 1")
        fn = measure_isolates if a.cmd == "measure-isolates" else measure_cli
        result = {"runs": a.runs, "platform": sys.platform, "metrics": fn(a.binary, a.runs)}
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump(result, f, indent=2)
            f.write("\n")
        for name, m in result["metrics"].items():
            print(f"{name}: median {m['median']}, first {m['first']}")
        return 0
    results = load_results(a.results)
    if a.cmd == "compare":
        text, failed = compare(results, load_baseline(a.baseline), a.baseline)
        print(text)
        return 1 if failed and not a.report_only else 0
    update(results, a.baseline, a.source)
    print(f"wrote {a.baseline}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
