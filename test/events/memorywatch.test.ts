// Spec 247: when the watch over a container's memory ends a run, and which: on a made-up container, whose time and memory the test moves, and with real
// processes for what each of them holds.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { MARGIN, MB, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { count, MemoryWatch, rateFor, yields, type Count, type Ended, type Eyes, type Listed, type Run } from "../../src/events/memorywatch.ts";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";

const LINUX = process.platform === "linux";

/** A container: what it may use, what others in it hold, and what each run holds; in MB. */
class Pod implements Eyes {
  readonly clock = new SimClock();
  readonly watch: MemoryWatch;
  readonly has = new Map<number, number>();
  readonly ended: { name: string; at: number; held: number; e: Ended }[] = [];
  readonly told: string[] = [];
  /** How many times it looked, and how often at each run. */
  looks = 0;
  chose = 0;
  /** What still goes away of an ended run, after it ended. */
  dying = 0;
  lag = 0;
  kills = 0;
  constructor(public bytes: number | null, public others = 100, public swap = 0, processors = 4) { this.watch = new MemoryWatch(this, this.clock, rateFor(processors)); }
  /** How often the limit was read. */
  limits = 0;
  limit(): MemoryLimit | null { this.limits++; return this.bytes === null ? null : { bytes: this.bytes * MB, fits: (this.bytes + this.swap) * MB, version: 2, folder: "/", container: true }; }
  /** What was given back so far. */
  get freed(): number { return this.ended.reduce((n, e) => n + e.held, 0) - this.dying; }
  get used(): number { return this.others + this.dying + [...this.has.values()].reduce((a, b) => a + b, 0); }
  use(): number { this.looks++; return this.used * MB; }
  /** Another session's largest run, and whether something is just going. */
  theirs = 0;
  leaving = false;
  count(pids: readonly number[]): Count { this.chose++; return { runs: pids.map(p => (this.has.get(p) ?? 0) * MB), theirs: this.theirs * MB, leaving: this.leaving }; }
  readonly yielding: number[] = [];
  yields(pid: number): void { this.yielding.push(pid); }
  oomKills(): number { return this.kills; }
  #pid = 0;
  run(name: string, mb: number): { pid: number; over: () => string | null } {
    const pid = ++this.#pid, r: Run = { name, pid, tell: t => { this.told.push(t); }, end: e => {
      const was = this.has.get(pid)!;
      this.ended.push({ name, at: this.clock.elapsed, held: was, e });
      this.has.delete(pid);
      this.dying += was;
      // Bit by bit.
      for (let i = 1; i <= this.lag; i++) this.clock.after(i, () => { this.dying -= was / this.lag; });
      if (this.lag === 0) this.dying = 0;
      h.over();
    } };
    this.has.set(pid, mb);
    const h = this.watch.add(r);
    return { pid, over: () => { this.has.delete(pid); return h.over(); } };
  }
  /** Moves time on by steps of a millisecond; `grow` says what happens in each. */
  pass(ms: number, grow: () => void = () => {}): void { for (let i = 0; i < ms; i++) { grow(); this.clock.advance(1); } }
  names(): string[] { return this.ended.map(e => e.name); }
}
const on = (...a: ConstructorParameters<typeof Pod>): Pod => { const p = new Pod(...a); p.watch.start(); return p; };

describe("what is ended", () => {
  test("the run that holds the most, once the rest is down to the margin, with the numbers", () => {
    const p = on(1024), small = p.run("rg", 50), big = p.run("npm", 300);
    p.pass(1000);
    expect(p.names()).toEqual([]);
    p.pass(1000, () => { if (p.has.has(big.pid)) p.has.set(big.pid, p.has.get(big.pid)! + 1); });
    expect(p.names()).toEqual(["npm"]);
    const { e } = p.ended[0]!, left = 1024 - e.usedBytes / MB;
    expect(left).toBeLessThanOrEqual(MARGIN(1024 * MB) / MB + 4);
    expect(left).toBeGreaterThan(95);
    expect(e).toMatchObject({ what: "npm", limitBytes: 1024 * MB });
    expect(e.reason).toBe(`this container may use 1,024 MB of memory, and only ${Math.floor(left)} MB of it were left. JHarness ended npm, which held ${e.heldBytes / MB} MB, the most of all that it runs, before`
      + " the system would end everything here. It needs less memory, such as with fewer parallel jobs or a smaller heap, or the container more");
    expect(p.has.has(small.pid)).toBeTrue();
  });
  test("in time, however fast it takes memory, up to 8 MB in a millisecond", () => {
    for (const [limit, rate] of [[512, 0.2], [512, 1], [512, 4], [2048, 8], [512, 8], [384, 4]] as const) {
      const p = on(limit), r = p.run("bomb", 0);
      let most = 0;
      p.pass(6000, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + rate); most = Math.max(most, p.used); });
      expect(p.names(), `${limit} MB at ${rate}`).toEqual(["bomb"]);
      expect(most, `${limit} MB at ${rate}`).toBeLessThan(limit - MARGIN(limit * MB) / MB + 5 * rate + 1);
    }
  });
  // The next look comes after the memory is gone when it is planned for a slower program, and only for some moments of its start, so by luck in a real container.
  test("before the limit, at any rate up to the fastest expected, whenever it begins, though a kill takes 2 ms to stop it", () => {
    const missed: string[] = [];
    for (const limit of [300, 512, 1024, 2048, 8192]) for (const rate of [2, 5, 8, 12, 16, 24, 32]) for (let phase = 0; phase <= 250; phase++) {
      const p = on(limit), r = p.run("bomb", 20);
      p.pass(phase);
      let left = 2, most = 0;
      while (left > 0 && p.used < limit) {
        p.has.set(r.pid, (p.has.get(r.pid) ?? 0) + rate);
        p.clock.advance(1);
        most = Math.max(most, p.used + p.freed);
        if (p.ended.length > 0) left--;
      }
      if (most >= limit) { missed.push(`${limit} MB at ${rate} MB/ms, begun after ${phase} ms`); break; }
    }
    expect(missed).toEqual([]);
  }, 60_000);
  test("one at a time: what an ended one still gives back isn't the next one's fault", () => {
    const p = on(2048);
    p.lag = 300;
    p.run("server", 400);
    const r = p.run("bomb", 500);
    p.pass(3000, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 2); });
    expect(p.names()).toEqual(["bomb"]);
  });
  test("a build that starts right after one was ended is ended as early", () => {
    const p = on(512);
    for (let i = 0; i < 4; i++) {
      const r = p.run("bomb" + i, 0);
      p.pass(150, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 4); });
      expect(p.names()).toHaveLength(i + 1);
      expect(p.ended[i]!.e.usedBytes / MB).toBeLessThan(512 - 64 + 8);
    }
  });
  test("the faster it grows the earlier, at most a quarter of the limit, and a slow one no earlier", () => {
    const at = (rate: number, processors = 4): number => {
      const p = new Pod(1024, 100, 0, processors), r = p.run("bomb", 0);
      p.watch.start();
      while (p.ended.length === 0) { p.has.set(r.pid, p.has.get(r.pid)! + rate); p.clock.advance(1); }
      return p.ended[0]!.e.usedBytes / MB;
    };
    // The mark is at 921.6 MB.
    expect(at(0.1)).toBeWithin(921, 922.5);
    expect(at(10)).toBeWithin(921.6 - 40, 921.6 - 40 + 11);
    // The first look knows of no growth yet, and the second may come right before the mark.
    expect(at(30)).toBeWithin(921.6 - 120, 921.6);
    expect(at(80, 64), "64 processors could take more, but no more than a quarter counts").toBeWithin(921.6 - 256, 921.6);
    expect([1, 4, 8, 9, 64].map(n => rateFor(n) / MB)).toEqual([32, 32, 32, 36, 256]);
  });
  test("one that took a lot at once a while ago isn't ended for it", () => {
    const p = on(1024), r = p.run("java", 100);
    p.pass(500);
    p.has.set(r.pid, 700);
    p.pass(2000);
    expect(p.names()).toEqual([]);
  });
  test("two that grow at once are both ended, also while the first still goes away", () => {
    const p = on(2048);
    p.lag = 400;
    const two = [p.run("a", 700), p.run("b", 600)];
    let most = 0;
    p.pass(2000, () => { for (const r of two) if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 1); most = Math.max(most, p.used); });
    expect(p.names()).toEqual(["a", "b"]);
    expect(most).toBeLessThan(2048);
  });
  test("a run is ended once, though it takes its time to go", () => {
    const p = on(512), calls: Ended[] = [];
    p.has.set(99, 400);
    p.watch.add({ name: "stuck", pid: 99, end: e => { calls.push(e); }, tell: t => { p.told.push(t); } });
    p.pass(5000);
    expect(calls).toHaveLength(1);
  });
});

describe("with another JHarness in the same container", () => {
  test("the larger run is ended by whoever runs it, whenever the two look", () => {
    for (const first of [0, 1]) for (let phase = 0; phase < 40; phase++) for (const [x, y] of [[4, 1], [1, 4], [3, 2.9]] as const) {
      const two = [on(1024), on(1024)] as const, [a, b] = two, runs = [a.run("a", 0), b.run("b", 0)] as const;
      for (const p of two) p.lag = 60;
      const share = (): void => {
        for (const [p, q] of [[a, b], [b, a]] as const) {
          p.others = 100 + q.dying + [...q.has.values()].reduce((n, m) => n + m, 0);
          p.theirs = Math.max(0, ...q.has.values());
          p.leaving = q.dying > 0;
        }
      };
      two[first]!.clock.advance(phase / 7);
      // Until one is ended, and a while longer: then the other takes a little more, less than comes back.
      for (let i = 0, left = 50; left > 0 && i < 5000; i++) {
        const over = a.ended.length + b.ended.length > 0;
        if (over) left--;
        for (const [p, r, rate] of [[a, runs[0], x], [b, runs[1], y]] as const) if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + (over ? 2 : rate));
        for (const p of [two[first]!, two[1 - first]!]) { share(); p.clock.advance(1); }
      }
      expect([a.names(), b.names()], `${x} and ${y}, ${phase}, ${first}`).toEqual(x > y ? [["a"], []] : [[], ["b"]]);
    }
  });
  test("ours is ended when theirs, though larger, isn't, and the reason says so", () => {
    const p = on(1000), r = p.run("npm", 200);
    p.theirs = 500;
    p.others = 100 + 500;
    p.pass(500);
    p.has.set(r.pid, 301);
    p.pass(8);
    expect(p.names()).toEqual([]);
    p.pass(8);
    expect(p.names()).toEqual(["npm"]);
    expect(p.ended[0]!.e.reason).toContain("JHarness ended npm, which held 301 MB, before the system would end everything here: another JHarness's run holds more, 500 MB, and wasn't ended in time. It needs");
  });
  test("above the second mark nobody is waited for", () => {
    const p = on(1000), r = p.run("npm", 200);
    p.theirs = 500;
    p.others = 600;
    p.pass(500);
    // The marks are at 900 and 950.
    p.has.set(r.pid, 351);
    p.pass(2);
    expect(p.names()).toEqual(["npm"]);
    expect(p.ended[0]!.e.reason).toContain("another JHarness's run holds more, 500 MB, and wasn't ended in time");
  });
  test("as long as the memory of theirs comes back, however slowly, ours stays", () => {
    const p = on(1000);
    p.run("npm", 300);
    p.others = 690;
    p.leaving = true;
    p.pass(100, () => { p.others -= 0.5; });
    expect([p.names(), p.used > 900]).toEqual([[], true]);
    p.pass(15);
    expect(p.names()).toEqual(["npm"]);
  });
  test("the other gets its moment each time", () => {
    const p = on(1000), r = p.run("npm", 200);
    p.theirs = 500;
    p.others = 600;
    for (let i = 0; i < 2; i++) {
      p.pass(300);
      p.has.set(r.pid, 301);
      p.pass(8);
      expect(p.names()).toEqual([]);
      p.has.set(r.pid, 200);
    }
  });
  test("alone, one that is just going keeps nothing from its end", () => {
    const p = on(1000), r = p.run("npm", 700);
    p.pass(300);
    p.has.set(r.pid, 801);
    p.pass(2);
    expect(p.names()).toEqual(["npm"]);
  });
});

describe("what isn't", () => {
  test("nothing while others alone are above both marks, and the user is told, not over and over", () => {
    const p = on(1000, 960);
    p.run("rg", 5);
    p.run("npm", 20);
    p.pass(60_000);
    expect(p.names()).toEqual([]);
    expect(p.told).toHaveLength(1);
    expect(p.told[0]).toBe("This container's memory is nearly used up: 985 MB of 1,000 MB. What this JHarness runs holds only 25 MB of it, so it ends nothing; the system may end everything here.");
    p.pass(10 * 60_000);
    expect(p.told).toHaveLength(2);
  });
  test("others that stay between the marks cost no small run its life, and a big one still ends before the limit", () => {
    // The marks are at 900 and 950.
    const p = on(1000, 920), rg = p.run("rg", 10);
    p.pass(5000);
    expect(p.names()).toEqual([]);
    rg.over();
    const r = p.run("bomb", 0);
    p.pass(5000, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 1); });
    expect(p.names()).toEqual(["bomb"]);
    expect(p.ended[0]!.e.usedBytes / MB).toBeWithin(950, 960);
    expect(p.chose, "what each holds isn't counted at every look").toBeLessThan(45);
  });
  // The mark that comes earlier with the growth says when to act, not whether that helps.
  test("a build that grows fast beside others right below the mark is ended in time, and nobody is told that nothing helps", () => {
    const wrong: string[] = [];
    for (const limit of [512, 1024, 2048]) for (const below of [5, 10, 20, 35, 50]) for (const rate of [2, 4, 8, 12, 15]) for (let phase = 0; phase < 40; phase++) {
      const p = on(limit, limit - MARGIN(limit * MB) / MB - below), r = p.run("npm", 0), at = `${limit} MB, others ${below} MB below, ${rate} MB/ms, after ${phase} ms`;
      p.pass(phase);
      while (p.ended.length === 0 && p.used < limit) { p.has.set(r.pid, p.has.get(r.pid)! + rate); p.clock.advance(1); }
      // Two looks at most after the second mark, or the kernel would be there first.
      if (p.told.length > 0) wrong.push("told: " + at);
      if (p.ended.length === 0 || p.ended[0]!.e.usedBytes / MB > limit - MARGIN(limit * MB) / MB / 2 + 2 * rate) wrong.push("late: " + at);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 30_000);
  test("room comes back: a run is judged anew", () => {
    const p = on(1000, 960);
    p.run("npm", 20);
    p.pass(100);
    p.others = 100;
    const r = p.run("bomb", 0);
    p.pass(140, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 8); });
    expect(p.names()).toEqual(["bomb"]);
    expect(p.ended[0]!.e.usedBytes / MB, "at the first mark").toBeLessThan(910);
  });
  test("swap that the container may use is room", () => {
    const p = on(512, 100, 512), r = p.run("npm", 500);
    p.pass(1000);
    expect(p.names()).toEqual([]);
    p.has.set(r.pid, 900);
    p.pass(300);
    expect(p.names()).toEqual(["npm"]);
  });
  test("without a limit it never looks, nor before it is turned on", () => {
    const p = on(null);
    p.run("npm", 5000);
    p.pass(5000);
    expect([p.looks, p.chose, p.names()]).toEqual([0, 0, []]);
    const q = new Pod(512), r = q.run("npm", 500);
    q.pass(5000);
    expect([q.looks, q.names()]).toEqual([0, []]);
    // What started before counts too.
    q.watch.start();
    q.pass(300);
    expect(q.names()).toEqual(["npm"]);
    expect(r.over()).toBeNull();
  });
});

describe("what it costs", () => {
  test("a few looks a second with much room, none when nothing runs", () => {
    const p = on(4096);
    p.pass(1000);
    expect([p.looks, p.clock.parked]).toEqual([0, 0]);
    const r = p.run("server", 200);
    p.pass(10_000);
    expect(p.looks).toBeWithin(80, 110);
    expect(p.chose, "nobody's processes are counted before it matters").toBe(0);
    r.over();
    const { looks } = p;
    p.pass(5000);
    expect([p.looks, p.clock.parked]).toEqual([looks, 0]);
  });
  test("the more the closer to the mark: 330 a second with 100 MB of room, one every millisecond right before it", () => {
    for (const [holds, most] of [[700, 330], [798, 1000]] as const) {
      const p = on(1000, 100);
      p.run("server", holds);
      p.pass(1000);
      expect(p.names()).toEqual([]);
      expect(p.looks).toBeWithin(most * 0.7, most + 1);
      expect(p.chose).toBe(0);
    }
  });
  test("and about once a second while one runs, also after there was none for a while", () => {
    const p = on(1024), r = p.run("npm", 600);
    p.pass(3000);
    expect(p.limits).toBeWithin(3, 5);
    p.bytes = 640;
    p.pass(1100);
    expect(p.names()).toEqual(["npm"]);
    expect(p.has.has(r.pid)).toBeFalse();
    const q = on(1024), s = q.run("npm", 600);
    q.pass(100);
    q.bytes = null;
    q.pass(1500);
    const { looks } = q;
    q.pass(2000);
    expect(q.looks).toBe(looks);
    q.bytes = 640;
    q.pass(1300);
    expect(q.names()).toEqual(["npm"]);
    expect(q.has.has(s.pid)).toBeFalse();
  });
  test("the limit is read again for each run", () => {
    const p = on(512);
    p.run("a", 200);
    p.pass(300);
    p.bytes = 2048;
    const b = p.run("b", 1000);
    p.pass(3000);
    expect(p.names()).toEqual([]);
    p.bytes = 1024;
    b.over();
    p.run("c", 750);
    p.pass(1000);
    expect(p.names()).toEqual(["c"]);
  });
  test("files that can't be read end nothing", () => {
    const p = on(512);
    p.use = () => { throw new Error("no descriptor"); };
    p.run("npm", 500);
    p.pass(1000);
    expect(p.names()).toEqual([]);
  });
});

test("a run waits for JHarness when both want a processor, once it is watched, and only there", () => {
  const none = on(null), early = new Pod(1024), p = on(1024);
  none.run("a", 1);
  early.run("a", 1);
  expect([none.yielding, early.yielding]).toEqual([[], []]);
  early.watch.start();
  expect(early.yielding).toEqual([1]);
  p.run("a", 1);
  p.run("b", 1);
  p.pass(3000);
  expect(p.yielding).toEqual([1, 2]);
});

test("one that the system killed for want of memory is told so, and no other", () => {
  const p = on(512), a = p.run("a", 100), b = p.run("b", 100);
  expect(a.over()).toBeNull();
  p.kills++;
  expect(b.over()).toBe("this container may use 512 MB of memory, and all of it was used up, so the system ended b. It needs less memory, such as with fewer parallel jobs or a"
    + " smaller heap, or the container more");
  expect(new Pod(null).run("c", 1).over()).toBeNull();
});

describe.if(LINUX)("what processes hold", () => {
  const started: Bun.Subprocess[] = [];
  afterEach(async () => { for (const p of started.splice(0)) { p.kill("SIGKILL"); await p.exited; } });
  const python = async (code: string, ...before: string[]): Promise<number> => {
    const p = Bun.spawn([...before, "/usr/bin/python3", "-I", "-c", code + "\nprint('ready', flush=True)\nimport time\ntime.sleep(60)"], { env: {}, stdout: "pipe", stderr: "inherit" });
    started.push(p);
    const r = p.stdout.getReader();
    expect(Buffer.from((await r.read()).value ?? []).toString()).toBe("ready\n");
    return p.pid;
  };
  const mb = (...pids: number[]): number[] => count(pids).runs.map(b => Math.round(b / MB));
  const BWRAP = ["/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
    // A container may refuse a new one.
    ...inFirstNamespace() ? ["--proc", "/proc"] : ["--ro-bind", "/proc", "/proc"], "--tmpfs", "/tmp", "--"];

  test("all below it, also what a thread started and what lost its parent in a sandbox", async () => {
    const one = await python("x = b'x' * (40 << 20)"),
      tree = await python("import subprocess, threading\nHOLD = \"x = b'x' * (30 << 20); print('up', flush=True); import time; time.sleep(60)\"\n"
        + "def run(argv):\n  p = subprocess.Popen(argv, stdout=subprocess.PIPE)\n  p.stdout.readline()\n"
        + "t = threading.Thread(target=run, args=(['/usr/bin/python3', '-I', '-c', HOLD],)); t.start(); t.join()\n"
        + "run(['/bin/sh', '-c', '\"$0\" -I -c \"$1\" & exit', '/usr/bin/python3', HOLD])", ...BWRAP);
    const [a, b] = mb(one, tree);
    expect(a).toBeWithin(40, 60);
    expect(b).toBeWithin(60, 100);
  });
  test("files in the sandbox's own /tmp and /dev, and shared memory once", async () => {
    const files = await python("open('/tmp/x', 'wb').write(b'x' * (50 << 20)); open('/dev/shm/y', 'wb').write(b'x' * (20 << 20))", ...BWRAP),
      shared = await python("import mmap, os\nm = mmap.mmap(-1, 60 << 20); m.write(b'x' * (60 << 20))\nfor i in range(3):\n  if os.fork() == 0:\n"
        + "    sum(m[::4096])\n    import time; time.sleep(60)\ntime = __import__('time'); time.sleep(1)", ...BWRAP);
    const [a, b] = mb(files, shared);
    expect(a).toBeWithin(70, 100);
    expect(b).toBeWithin(60, 110);
  }, 20_000);
  const nice = (pid: number): number => { const t = readFileSync(`/proc/${pid}/stat`, "latin1"); return Number(t.slice(t.lastIndexOf(")") + 2).split(" ")[16]); };
  const below = (pid: number): number[] => readFileSync(`/proc/${pid}/task/${pid}/children`, "latin1").split(" ").filter(c => c.trim() !== "").map(Number).flatMap(c => [c, ...below(c)]);
  test("the priority reaches what a run has started already, its threads, and what it starts later", async () => {
    const more = "import subprocess, threading, time\nthreading.Thread(target=time.sleep, args=(60,), daemon=True).start()\nsubprocess.Popen(['/usr/bin/sleep', '60'])\n"
      + "def later():\n  time.sleep(0.5); subprocess.Popen(['/usr/bin/sleep', '61'])\nthreading.Thread(target=later).start()", pid = await python(more, ...BWRAP);
    yields(pid);
    const all = (): number[] => [pid, ...below(pid)], python3 = below(pid)[1]!;
    expect(all().length).toBe(4);
    expect(all().map(nice)).toEqual([19, 19, 19, 19]);
    for (const t of readdirSync(`/proc/${python3}/task`)) expect(nice(Number(t))).toBe(19);
    await until("the later one", () => all().length === 5);
    expect(all().map(nice)).toEqual([19, 19, 19, 19, 19]);
    expect(nice(process.pid)).toBeLessThan(19);
  });
  // The other's is started by a process that isn't below this one, as another session's isn't.
  test("another JHarness's sandbox is known by its mark", async () => {
    const [bwrap, ...rest] = BWRAP, mark = ["--unsetenv", "JHARNESS_RUN_" + "0".repeat(32)];
    // Its child has ended before it says so, or what both hold would count twice; nobody has asked how it ended.
    const HOLD = "x = b'x' * (45 << 20); open('/tmp/x', 'wb').write(b'x' * (15 << 20)); "
      + "import os; c = os.fork() or os._exit(0); os.waitid(os.P_PID, c, os.WEXITED | os.WNOWAIT)", ends: (() => void)[] = [];
    const beside = async (more: readonly string[], around: readonly string[] = []): Promise<void> => {
      const p = Bun.spawn([...around, "/bin/sh", "-c", '"$@" & echo $!; wait', "sh", bwrap!, ...more, ...rest.filter(o => o !== "--die-with-parent"), "/usr/bin/python3", "-I", "-c", HOLD + "\nprint('up', flush=True)\nimport time\ntime.sleep(60)"], { env: { ...process.env }, stdout: "pipe" }), said = p.stdout.getReader();
      let text = "";
      // As a session that was started somewhere else: its parent is gone from above it.
      while (!text.includes("up")) text += Buffer.from((await said.read()).value ?? []).toString();
      const pid = Number(/\d+/.exec(text)![0]);
      ends.push(() => { for (const q of [...below(pid), pid]) try { process.kill(q, "SIGKILL"); } catch { /* it went with another */ } });
      p.kill("SIGKILL");
      await p.exited;
    };
    try {
      const own = await python(HOLD, bwrap!, ...mark, ...rest), theirs = (): number => count([own]).theirs / MB;
      expect(theirs(), "ours").toBe(0);
      await beside([]);
      expect(theirs(), "somebody's, without a mark").toBe(0);
      // Where this machine can give it a group of its own.
      const scope = ["systemd-run", "--user", "--scope", "--quiet", "--collect", "--"], can = Bun.which(scope[0]!) !== null && Bun.spawnSync([...scope, "true"], { stderr: "ignore" }).exitCode === 0;
      if (can) {
        await beside(mark, scope);
        expect(theirs(), "one with a limit of its own").toBe(0);
      }
      await beside(mark);
      expect(theirs()).toBeWithin(60, 80);
      // At any one look some other process of this machine may be just going. Its dead child, which only waits to be asked about, would be there at every one.
      await until("a look with nothing that is going", () => !count([own]).leaving);
    } finally { ends.forEach(end => end()); }
    await until("their end", () => count([started[0]!.pid]).theirs === 0);
  });
  test("one that is just going counts only while another JHarness is there", () => {
    const p = (pid: number, parent: number, more: Partial<Listed> = {}): Listed => ({ pid, parent, own: 0, shared: 0, going: false, jharness: false, marked: false, ...more }),
      me = p(9_000_010, 1, { jharness: true }), run = p(9_000_011, 9_000_010, { marked: true, own: 5 }), gone = p(9_000_020, 1, { going: true }), other = p(9_000_030, 1, { jharness: true });
    const leaving = (...all: Listed[]): boolean => count([run.pid], [me, run, ...all], me.pid).leaving;
    expect([leaving(), leaving(gone), leaving(other), leaving(p(9_000_031, 1, { marked: true })), leaving(other, p(3, 2, { going: true }))]).toEqual([false, false, false, false, false]);
    expect([leaving(gone, other), leaving(gone, p(9_000_031, 1, { marked: true }))]).toEqual([true, true]);
    expect(leaving(other, p(9_000_012, run.pid, { going: true })), "our own").toBeFalse();
    expect(leaving(gone, p(9_000_013, me.pid, { jharness: true })), "our guard").toBeFalse();
  });
  test("nothing for one that is gone, or none", async () => {
    const p = await python("pass");
    started[0]!.kill("SIGKILL");
    await until("its end", () => started[0]!.signalCode !== null);
    expect(mb(p, 4_194_999)).toEqual([0, 0]);
    expect(count([]).runs).toEqual([]);
  });
});
