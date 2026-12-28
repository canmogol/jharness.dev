// Started by sharedproc.test.ts as JHarness would be, below other processes and with the prompt in its arguments: MODE WORKSPACE TMP HOME PROMPT.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import { ChildSandbox, newProcForTests } from "../../src/process/childsandbox.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { PYTHON, runner, script, until } from "../support/sandbox.ts";

const [mode, ws, tmp, home] = process.argv.slice(2) as [string, string, string, string];
newProcForTests(false);
const threads = (pid: number): string[] => readdirSync(`/proc/${pid}/task`), control = readFileSync("/proc/self/cmdline", "latin1");
const above: number[] = [];
for (let p = process.ppid; p > 0; p = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, "utf8"))![1])) above.push(p);
const s = await ChildSandbox.detect(sessionPolicy(ws, tmp, home));
if (s.reason !== null) throw new Error(s.reason);

if (mode === "look") {
  const known = threads(process.pid);
  // It waits for the list, which has the threads that JHarness starts after it.
  const run = runner(s).run(script(ws, `for i in $(seq 200); do [ -e go ] && break; sleep 0.05; done
${PYTHON} -I - <<'P'
import os
numbers = open('numbers').read().split()
for n in numbers:
    for f in ('cmdline', 'task/' + n + '/cmdline', 'environ', 'comm'):
        try: print(open('/proc/' + n + '/' + f, 'rb').read().replace(b'\\0', b' ').decode('latin1'))
        except OSError: pass
print('looked at', len(numbers))
P`), [], ws, 30_000);
  await Bun.sleep(300);
  new Worker("data:text/javascript,setInterval(() => {}, 1000)");
  await until("a new thread", () => threads(process.pid).some(t => !known.includes(t)));
  const own = threads(process.pid), numbers = [...own, ...above.flatMap(threads)];
  writeFileSync(ws + "/numbers", numbers.join(" "));
  writeFileSync(ws + "/go", "");
  const { output } = await run;
  console.log(JSON.stringify({ seen: output, threads: own.length, numbers: numbers.length, control }));
} else {
  const events: Event[] = [], r = runner(s, events), parent = process.ppid;
  let starts = 0;
  // Its list of covers is made; now the shell above goes.
  r.beforeStart = () => {
    if (starts++ > 0) return;
    process.kill(parent, "SIGKILL");
    for (let i = 0; i < 500 && existsSync("/proc/" + parent); i++) Bun.sleepSync(10);
  };
  const { exitCode, output } = await r.run(script(ws, "echo ran"), [], ws, 20_000);
  const failed = events.find(e => e.type === "process.completed")!.body["output"];
  console.log(JSON.stringify({ exitCode, output, starts, failed }));
}
process.exit(0);
