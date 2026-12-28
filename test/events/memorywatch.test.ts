// Spec 247: when the watch over a container's memory ends a run, and which: on a made-up container, whose time and memory the test moves, and with real
// processes for what each of them holds.
import { afterEach, describe, expect, test } from "bun:test";
import { MARGIN, MB, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { held, MemoryWatch, type Ended, type Eyes, type Run } from "../../src/events/memorywatch.ts";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";

const LINUX = process.platform === "linux";

/** A container: what it may use, what others in it hold, and what each run holds; in MB. */
class Pod implements Eyes {
  readonly clock = new SimClock();
  readonly watch = new MemoryWatch(this, this.clock);
  readonly has = new Map<number, number>();
  readonly ended: { name: string; at: number; e: Ended }[] = [];
  readonly told: string[] = [];
  /** How many times it looked, and how often at each run. */
  looks = 0;
  chose = 0;
  /** What still goes away of an ended run, after it ended. */
  dying = 0;
  lag = 0;
  kills = 0;
  constructor(public bytes: number | null, public others = 100, public swap = 0) {}
  limit(): MemoryLimit | null { return this.bytes === null ? null : { bytes: this.bytes * MB, fits: (this.bytes + this.swap) * MB, version: 2, folder: "/", container: true }; }
  get used(): number { return this.others + this.dying + [...this.has.values()].reduce((a, b) => a + b, 0); }
  use(): number { this.looks++; return this.used * MB; }
  held(pids: readonly number[]): number[] { this.chose++; return pids.map(p => (this.has.get(p) ?? 0) * MB); }
  oomKills(): number { return this.kills; }
  #pid = 0;
  run(name: string, mb: number): { pid: number; over: () => string | null } {
    const pid = ++this.#pid, r: Run = { name, pid, tell: t => { this.told.push(t); }, end: e => {
      this.ended.push({ name, at: this.clock.elapsed, e });
      const gone = (): void => { this.dying -= was; }, was = this.has.get(pid)!;
      this.has.delete(pid);
      this.dying += was;
      if (this.lag > 0) this.clock.after(this.lag, gone); else gone();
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
    expect(left).toBeLessThanOrEqual(MARGIN(1024 * MB) / MB);
    expect(left).toBeGreaterThan(90);
    expect(e).toMatchObject({ what: "npm", limitBytes: 1024 * MB });
    expect(e.reason).toBe(`this container may use 1,024 MB of memory, and only ${Math.floor(left)} MB of it were left. JHarness ended npm, which held the most, ${e.heldBytes / MB} MB, before`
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

describe("what isn't", () => {
  test("nothing while others alone are above both marks, and the user is told, not over and over", () => {
    const p = on(1000, 960);
    p.run("rg", 5);
    p.run("npm", 20);
    p.pass(60_000);
    expect(p.names()).toEqual([]);
    expect(p.told).toHaveLength(1);
    expect(p.told[0]).toBe("This container's memory is nearly used up: 985 MB of 1,000 MB. What JHarness runs holds only 25 MB of it, so JHarness ends nothing; the system may end everything here.");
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
  test("room comes back: a run is judged anew", () => {
    const p = on(1000, 960);
    p.run("npm", 20);
    p.pass(100);
    p.others = 100;
    const r = p.run("bomb", 0);
    p.pass(3000, () => { if (p.has.has(r.pid)) p.has.set(r.pid, p.has.get(r.pid)! + 1); });
    expect(p.names()).toEqual(["bomb"]);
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
    expect(p.looks).toBeWithin(35, 50);
    expect(p.chose, "nobody's processes are counted before it matters").toBe(0);
    r.over();
    const { looks } = p;
    p.pass(5000);
    expect([p.looks, p.clock.parked]).toEqual([looks, 0]);
  });
  test("the more the closer to the mark: 80 a second with 100 MB of room, one every millisecond right before it", () => {
    for (const [holds, most] of [[700, 80], [798, 1000]] as const) {
      const p = on(1000, 100);
      p.run("server", holds);
      p.pass(1000);
      expect(p.names()).toEqual([]);
      expect(p.looks).toBeWithin(most * 0.7, most + 1);
      expect(p.chose).toBe(0);
    }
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
  const mb = (...pids: number[]): number[] => held(pids).map(b => Math.round(b / MB));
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
  test("nothing for one that is gone, or none", async () => {
    const p = await python("pass");
    started[0]!.kill("SIGKILL");
    await until("its end", () => started[0]!.signalCode !== null);
    expect(mb(p, 4_194_999)).toEqual([0, 0]);
    expect(held([])).toEqual([]);
  });
});
