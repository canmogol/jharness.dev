#!/usr/bin/env python3
"""CI performance benchmarks (spec 158, D-194; limits by spec 252): measure, compare with a checked-in baseline, update the baseline.

  perf-bench.py check JHARNESS_BIN BENCH --bun BUN --baseline FILE --out FILE   all of them, against the baseline; what CI runs
  perf-bench.py measure-isolates BENCH --out FILE [--runs N]       an engine's start and one run in it (test/support/bench.ts)
  perf-bench.py measure-cli JHARNESS_BIN --out FILE [--runs N]     start-up and a replayed turn (time, peak RSS)
  perf-bench.py measure-machine BUN --out FILE [--runs N]          the yardstick: a small fixed program of the pinned Bun
  perf-bench.py compare --baseline FILE RESULTS...                 a Markdown table; exit 1 on a regression
  perf-bench.py update --baseline FILE [--source TEXT] RESULTS...  write the middle one of the results' best runs as the baseline

A metric fails when its best run is over FACTOR times the baseline, or when its median is at or over the product's hard limit (with or
without a baseline). The best run, because a busy machine only ever makes one slower. The limits for times follow the machine: they are as much
longer or shorter as it takes for the yardstick than the baseline's did. `check` measures again when something fails, and only what fails
twice counts. It also fails when a baseline is missing, so that a renamed file doesn't switch it off. With --report-only the exit is 0.
"""
import argparse
import hashlib
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
import threading
import time

FACTOR = 1.5

# name: (what is measured, unit, hard limit or None, whether it has a limit by its baseline)
METRICS = {
    "yardstick_ms": ("The machine itself: a small fixed program", "ms", None, False),
    "startup_ms": ("Start-up to first output, `jharness --version`", "ms", 2000, True),
    "turn_ms": ("Replayed one-step turn, start to exit", "ms", None, True),
    "turn_rss_mb": ("Peak RSS of the replayed turn", "MB", None, True),
    "isolate_create_ms": ("Engine start, up to the answer of an empty block", "ms", 300, True),
    "isolate_first_ms": ("First engine in the process", "ms", None, False),  # measured once a run: twice the usual comes by chance
    "isolate_run_ms": ("One run in an engine, fresh context, `api.readFile`", "ms", None, True),
}

# What JHarness's start is made of too: a new process, its memory, and JavaScript that has never run before. It must not change, or the baselines are void.
YARDSTICK = """const a = Array.from({ length: 30000 }, (_, i) => `${i * 7919 % 30011}:x`).sort();
if (JSON.parse(JSON.stringify(a)).length !== 30000) process.exit(1);
"""
TIMEOUT_S = 120
SETUP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "setup.sh")
REPLAY = ['{"reply":"```js\\napi.readFile(\\"a.txt\\")\\n```"}', '{"reply":"The file says hello."}']


def metric(samples):
    """The best sample; the first on its own (it pays for cold caches), and the median of the rest."""
    rest = samples[1:] or samples
    return {"best": round(min(samples), 2), "median": round(statistics.median(rest), 2), "first": round(samples[0], 2), "samples": samples}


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
        "isolate_first_ms": metric(create[:1]),
        "isolate_run_ms": metric(run),
    }


def build_yardstick(bun, folder):
    """A program of its own, as Bun would look through the folders above a script, however full they are."""
    source, program = os.path.join(folder, "yardstick.js"), os.path.join(folder, "yardstick")
    with open(source, "w", encoding="utf-8") as f:
        f.write(YARDSTICK)
    subprocess.run([bun, "build", "--compile", "--outfile", program, source], check=True, stdout=subprocess.DEVNULL, cwd=folder)
    return program


def measure_machine(bun, runs, between=lambda: None):
    """The yardstick's runs, half of them before `between` and half after: a machine may be slower for a while."""
    with tempfile.TemporaryDirectory() as tmp:
        program = build_yardstick(bun, tmp)
        samples = []
        for n in (runs - runs // 2 + 1, runs // 2):
            if samples:
                between()
            samples += [run_once([program])[0] * 1000 for _ in range(n)]
    return {"yardstick_ms": metric(samples)}


def measure_all(binary, bench, bun):
    rest = {}
    machine = measure_machine(bun, 20, lambda: rest.update({**measure_cli(binary, 10), **measure_isolates(bench, 20)}))
    return {**machine, **rest}


def load_results(paths):
    """Each metric's measurements, one for each file that has it, and what the files' yardsticks are."""
    merged, yardsticks = {}, set()
    for path in paths:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for name, m in data["metrics"].items():
            if name not in METRICS:
                raise SystemExit(f"{path}: unknown metric {name}")
            merged.setdefault(name, []).append(m)
        if "yardstick_ms" in data["metrics"]:
            yardsticks.add(data.get("yardstick"))
    return merged, yardsticks


def write_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")


def load_baseline(path):
    if not os.path.exists(path):
        return {"metrics": {}}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def fmt(v):
    return "" if v is None else f"{v:,.1f}"


def slower(results, base):
    """How many times the baseline's time this machine takes: below 1 on a faster one, where a slower program would pass otherwise."""
    now, then = results.get("yardstick_ms"), base.get("yardstick_ms")
    return 1.0 if now is None or not then else now["best"] / then


def compare(results, baseline, baseline_path):
    """Returns (Markdown, the metrics that fail, those without a baseline)."""
    base = baseline.get("metrics", {})
    by = slower(results, base)
    rows, failed, missing = [], set(), set()
    for name, (label, unit, limit, limited) in METRICS.items():
        if name not in results:
            continue
        m, b = results[name], base.get(name)
        v = m["best"]
        bar = b * FACTOR * (by if unit == "ms" else 1) if limited and b is not None else None
        if limit is not None and m["median"] >= limit:
            verdict = f"**fail**: at or over the {limit:,} {unit} limit"
            failed.add(name)
        elif not limited:
            verdict = "shown only"
        elif b is None:
            verdict = "no baseline"
            missing.add(name)
        elif v > bar:
            verdict = f"**fail**: {v / b:.2f}× the baseline"
            failed.add(name)
        else:
            verdict = "ok"
        ratio = "" if not b else f"{v / b:.2f}×"
        limit_text = "" if limit is None else f"{limit:,}"
        rows.append(f"| {label} | {unit} | {fmt(v)} | {fmt(m['median'])} | {fmt(m['first'])} | {fmt(b)} | {ratio} "
                    f"| {fmt(bar)} | {limit_text} | {verdict} |")
    target = baseline.get("target", os.path.splitext(os.path.basename(baseline_path))[0])
    lines = [
        f"### Benchmarks, {target}",
        "",
        f"Fails when the best run is over {FACTOR}× the baseline, or the median at the limit. "
        + f"This machine takes {by:.2f} times as long as the baseline's, and the limits for times follow it. "
        + f"Baseline: `{baseline_path}`" + (f" ({baseline['source']})" if baseline.get("source") else "") + ".",
        "",
        "| Metric | Unit | Best | Median | First | Baseline | Ratio | Fails above | Limit | Result |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        *rows,
        "",
        "A new baseline is a deliberate change: docs/testing/benchmarks.md.",
        "",
    ]
    return "\n".join(lines), failed, missing


def check(measure, baseline, baseline_path):
    """Measures, and once more when something fails. Returns (Markdown, whether it fails, the results of each time)."""
    text, runs, failed = [], [], set()
    for again in (False, True):
        runs.append(measure())
        shown, bad, missing = compare(runs[-1], baseline, baseline_path)
        text.append(shown)
        if missing:
            text.append(f"**No baseline** for {', '.join(sorted(missing))} in `{baseline_path}`.\n")
            return "\n".join(text), True, runs
        failed = bad & failed if again else bad
        if not failed:
            break
        if not again:
            text.append("Something fails, so all is measured once more; only what fails again counts.\n")
    if len(runs) > 1:
        text.append(f"**Failed twice**: {', '.join(sorted(failed))}.\n" if failed else "Nothing failed twice.\n")
    return "\n".join(text), bool(failed), runs


def yardstick_of(setup):
    """What a baseline's times hold for: the pinned Bun and the fixed program. Another one of either makes them void."""
    with open(setup, encoding="utf-8") as f:
        bun = re.search(r"^B=(\d+\.\d+\.\d+);", f.read(), re.M).group(1)
    return f"Bun {bun}, program {hashlib.sha256(YARDSTICK.encode()).hexdigest()[:12]}"


def update(results, yardsticks, baseline_path, source):
    now = yardstick_of(SETUP)
    if yardsticks - {now}:
        raise SystemExit(f"the results were measured with {', '.join(sorted(map(str, yardsticks)))}, and this is {now}: measure again")
    baseline = load_baseline(baseline_path)
    if yardsticks and baseline.get("yardstick") != now:
        # What another Bun or program was measured with says nothing beside these.
        baseline.pop("metrics", None)
    baseline.setdefault("target", os.path.splitext(os.path.basename(baseline_path))[0])
    metrics = baseline.setdefault("metrics", {})
    for name, runs in results.items():
        metrics[name] = round(statistics.median(m["best"] for m in runs), 1)
    if source:
        baseline["source"] = source
    if "yardstick_ms" in results:
        baseline["yardstick"] = now
    write_json(baseline_path, {"target": baseline["target"], **{k: v for k, v in baseline.items() if k not in ("target", "metrics")},
                               "metrics": {k: metrics[k] for k in METRICS if k in metrics}})


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    measures = {"measure-isolates": (measure_isolates, 20), "measure-cli": (measure_cli, 10), "measure-machine": (measure_machine, 20)}
    for name, (_, runs) in measures.items():
        m = sub.add_parser(name)
        m.add_argument("binary")
        m.add_argument("--out", required=True)
        m.add_argument("--runs", type=int, default=runs)
    k = sub.add_parser("check")
    k.add_argument("binary")
    k.add_argument("bench")
    k.add_argument("--bun", required=True)
    k.add_argument("--out", required=True)
    c = sub.add_parser("compare")
    c.add_argument("results", nargs="+")
    for x in (k, c):
        x.add_argument("--baseline", required=True)
        x.add_argument("--report-only", action="store_true")
    u = sub.add_parser("update")
    u.add_argument("--baseline", required=True)
    u.add_argument("--source")
    u.add_argument("results", nargs="+")
    a = ap.parse_args(argv)

    if a.cmd in measures:
        if a.runs < 1:
            raise SystemExit("--runs must be at least 1")
        result = {"runs": a.runs, "platform": sys.platform, "yardstick": yardstick_of(SETUP), "metrics": measures[a.cmd][0](a.binary, a.runs)}
        write_json(a.out, result)
        for name, m in result["metrics"].items():
            print(f"{name}: best {m['best']}, median {m['median']}, first {m['first']}")
        return 0
    if a.cmd == "check":
        text, failed, runs = check(lambda: measure_all(a.binary, a.bench, a.bun), load_baseline(a.baseline), a.baseline)
        write_json(a.out, {"platform": sys.platform, "yardstick": yardstick_of(SETUP), "metrics": runs[0], **({"again": runs[1]} if len(runs) > 1 else {})})
        print(text)
        return 1 if failed and not a.report_only else 0
    results, yardsticks = load_results(a.results)
    if a.cmd == "compare":
        text, failed, _ = compare({k: runs[-1] for k, runs in results.items()}, load_baseline(a.baseline), a.baseline)
        print(text)
        return 1 if failed and not a.report_only else 0
    update(results, yardsticks, a.baseline, a.source)
    print(f"wrote {a.baseline}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
