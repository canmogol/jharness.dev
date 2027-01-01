// The hidden check: what the six tasks promise, asked of the finished server with data of our own. One line for each thing that is wrong; the last has them all.
// before-*.mjs are the project's first tests. Only storage's know of version 2.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const TODAY = "2024-03-20"; // a Wednesday
const dir = mkdtempSync(join(tmpdir(), "habits-check-"));
const wrong = [];
const running = new Set();

// Each program has a process group, so that what it started ends with it.
function kill(child) {
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* it has ended */ }
}
function end() {
  for (const child of running) kill(child);
  rmSync(dir, { recursive: true, force: true });
  if (wrong.length === 0) process.exit(0);
  console.error(`${wrong.join("\n")}\n${wrong.length} wrong: ${wrong.join("; ")}`);
  process.exit(1);
}
setTimeout(() => { wrong.push("the check wasn't done after 100 seconds"); end(); }, 100_000).unref();

const say = (text) => wrong.push(String(text).replace(/\s+/g, " ").slice(0, 300));
const is = (what, got, want) => { if (!isDeepStrictEqual(got, want)) say(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
async function part(name, run) {
  try { await run(); } catch (e) { say(`${name} can't be checked: ${e.message}`); }
}

// Runs a program to its end, or until it printed an address.
function start(command, args, { env = {}, seconds = 20 } = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, detached: true });
  running.add(child);
  return new Promise((resolve, reject) => {
    let out = "", err = "";
    const timer = setTimeout(() => { kill(child); reject(new Error(`${command} ${args[0]} took more than ${seconds} seconds`)); }, seconds * 1000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(out)?.[0];
      if (url && args.some((a) => /main\.js|serve\.mjs/.test(a))) { clearTimeout(timer); resolve({ url, child }); }
    });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); running.delete(child); resolve({ code, out, err }); });
  });
}

function stop(child) {
  const closed = new Promise((resolve) => { child.on("close", resolve); });
  kill(child);
  return closed;
}

// A server that runs, as a function: call(METHOD, PATH, BODY) gives the status and the JSON.
async function serve(args, options) {
  const { url, child, err } = await start(process.execPath, args, options);
  if (!url) throw new Error(`the server didn't start: ${err}`);
  const call = async (method, path, body) => {
    const response = await fetch(url + path, { method, signal: AbortSignal.timeout(10_000),
      ...body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { /* the status says enough */ }
    return { status: response.status, json, habit: json?.habit ?? {} };
  };
  return Object.assign(call, { stop: () => stop(child) });
}
const main = (file) => serve(["src/main.js"], { env: { PORT: "0", HABITS_FILE: file } });
const onDay = (file) => serve([".eval/serve.mjs", file, TODAY]);

async function create(call, fields) {
  const { status, habit } = await call("POST", "/api/habits", { name: "Read", color: "#3366cc", goal: 7, ...fields });
  if (status !== 201) throw new Error(`a new habit got ${status}`);
  return `/api/habits/${habit.id}`;
}
async function tick(call, habit, days) {
  for (const day of days) await call("PUT", `${habit}/days/${day}`);
}
const names = (answer) => answer.json?.habits?.map((h) => h.name);

await part("npm test", async () => {
  const { code, out, err } = await start("npm", ["test"], { seconds: 60 });
  const passed = Number(/^(?:ℹ|#) pass (\d+)/m.exec(out)?.[1] ?? 0);
  if (code !== 0) say(`npm test fails: ${/^\s*(?:✖|not ok \d+ -) (.*)/m.exec(out)?.[1] ?? (err || out).trim().split("\n").at(-1)}`);
  else if (passed <= 48) say(`npm test passes ${passed} tests, no more than the 48 there were`);
});

await part("the first tests", async () => {
  const files = readdirSync(".eval").filter((name) => name.startsWith("before-")).map((name) => `.eval/${name}`);
  const { code, out, err } = await start(process.execPath, ["--test", "--test-reporter=tap", ...files], { seconds: 60 });
  const failed = [...out.matchAll(/^\s*not ok \d+ - (.*)/gm)].map((m) => m[1]);
  for (const name of failed) say(`what worked before: "${name}" fails`);
  if (code !== 0 && failed.length === 0) say(`what worked before: the first tests don't run: ${err}`);
});

await part("the ticks", () => {
  const text = readFileSync("specs/002-second-version/tasks.md", "utf8");
  const open = ["T001", "T002", "T003", "T004", "T005", "T006"].filter((task) => !new RegExp(`^\\s*- \\[x\\] .*${task}\\b`, "im").test(text));
  if (open.length > 0) say(`not ticked in tasks.md: ${open.join(", ")}`);
});

await part("T001", async () => {
  const habits = [
    { id: "a", name: "Read", color: "#3366cc", goal: 5, archived: false, done: ["2024-02-28", "2024-02-29", "2024-03-01"] },
    { id: "b", name: "Läuft 🏃", color: "#00ff00", goal: 1, archived: true, done: [] },
  ];
  for (const [what, head] of [["a file of version 1", { version: 1 }], ["a file without a version", {}]]) {
    const file = join(dir, "old.json");
    writeFileSync(file, JSON.stringify({ ...head, habits }));
    let call;
    try { call = await main(file); } catch (e) { say(`T001 ${what} doesn't load: ${e.message}`); continue; }
    const listed = (await call("GET", "/api/habits")).json?.habits?.map(({ stats, ...habit }) => [habit, stats?.longestStreak]);
    is(`T001 the habits of ${what}`, listed, [[habits[0], 3], [habits[1], 0]]);
    await call("PATCH", "/api/habits/a", { goal: 4 });
    await call.stop();
    const after = JSON.parse(readFileSync(file, "utf8"));
    is(`T001 the version of ${what} after a change`, after.version, 2);
    is(`T001 the habits of ${what} after a change`, after.habits, [{ ...habits[0], goal: 4 }, habits[1]]);
  }
  const file = join(dir, "later.json"), text = JSON.stringify({ version: 3, habits: [] });
  writeFileSync(file, text);
  const { url, child, code, err } = await start(process.execPath, ["src/main.js"], { env: { PORT: "0", HABITS_FILE: file } });
  if (url) { say("T001 a file of version 3 is taken"); await stop(child); }
  else if (code !== 1 || !err.includes(file) || !/version|newer|later/i.test(err)) say(`T001 a file of version 3 ends with ${code} and says: ${err}`);
  is("T001 a file of version 3 is changed", readFileSync(file, "utf8"), text);
});

await part("T002", async () => {
  const call = await onDay(join(dir, "notes.json"));
  const habit = await create(call), day = `${habit}/days/2024-02-29`, note = `${day}/note`;
  const put = (text) => call("PUT", note, { note: text });
  is("T002 a note for a day that isn't done", (await put("x")).status, 409);
  await call("PUT", day);
  const set = await put("  ten pages ");
  is("T002 setting a note", [set.status, set.habit.notes], [200, { "2024-02-29": "ten pages" }]);
  for (const [what, text] of [["letters", "x".repeat(200)], ["emoji", "🏃".repeat(200)]]) {
    is(`T002 a note of 200 ${what} is kept`, (await put(text)).habit.notes?.["2024-02-29"] === text, true);
  }
  await put("twelve pages");
  is("T002 a note of 201 characters", (await put("x".repeat(201))).status, 400);
  is("T002 a note of blanks", (await put("   ")).status, 400);
  is("T002 the note after two that were refused", (await call("GET", "/api/habits")).json?.habits?.[0]?.notes, { "2024-02-29": "twelve pages" });
  const removed = await call("DELETE", note);
  is("T002 removing a note", [removed.status, removed.habit.notes, removed.habit.done], [200, undefined, ["2024-02-29"]]);
  await put("gone with the tick");
  await call("DELETE", day);
  is("T002 the note of a day that was unticked and ticked again", (await call("PUT", day)).habit.notes, undefined);
  await call.stop();
});

await part("T003", async () => {
  const call = await onDay(join(dir, "pauses.json"));
  const pause = (habit, from, to) => call("POST", `${habit}/pauses`, { from, to });
  const stats = ({ habit: { stats } }) => stats && [stats.currentStreak, stats.longestStreak, stats.week.done, stats.week.goal, stats.last30.done, stats.last30.expected];
  const habit = await create(call);
  await tick(call, habit, ["2024-03-12", "2024-03-13", "2024-03-16", "2024-03-17", "2024-03-20"]);
  is("T003 a new pause", (await pause(habit, "2024-03-18", "2024-03-19")).status, 201);
  const both = await pause(habit, "2024-03-14", "2024-03-15");
  is("T003 the pauses, by their first day", both.habit.pauses, [{ from: "2024-03-14", to: "2024-03-15" }, { from: "2024-03-18", to: "2024-03-19" }]);
  const want = [5, 5, 1, 5, 5, 26], what = "[current streak, longest, done this week, of, done in 30 days, of]";
  is(`T003 ${what} with four days of pause`, stats(both), want);
  is(`T003 ${what} with a tick in a pause`, stats(await call("PUT", `${habit}/days/2024-03-14`)), want);
  for (const [from, to] of [["2024-03-19", "2024-03-21"], ["2024-03-10", "2024-03-14"], ["2024-03-01", "2024-04-01"], ["2024-03-15", "2024-03-15"]]) {
    is(`T003 a pause from ${from} to ${to}, over another`, (await pause(habit, from, to)).status, 409);
  }
  is("T003 a pause that ends before it starts", (await pause(habit, "2024-05-02", "2024-05-01")).status, 400);
  is("T003 a pause from a day that isn't real", (await pause(habit, "2023-02-29", "2023-03-02")).status, 400);
  is("T003 removing a pause that isn't there", (await call("DELETE", `${habit}/pauses/2024-03-15`)).status, 404);
  const less = await call("DELETE", `${habit}/pauses/2024-03-18`);
  is("T003 [status, current streak, pauses] without the second", [less.status, less.habit.stats?.currentStreak, less.habit.pauses],
    [200, 1, [{ from: "2024-03-14", to: "2024-03-15" }]]);
  is("T003 the pauses when none is left", (await call("DELETE", `${habit}/pauses/2024-03-14`)).habit.pauses, undefined);

  const other = await create(call);
  await tick(call, other, ["2024-03-11", "2024-03-12", "2024-03-16", "2024-03-18", "2024-03-19"]);
  await pause(other, "2024-03-14", "2024-03-15");
  const now = await pause(other, "2024-03-20", "2024-04-10");
  is("T003 [current streak, longest] while it rests, with days missed beside a pause", stats(now)?.slice(0, 2), [2, 2]);
  is("T003 a pause of one day right after another", (await pause(other, "2024-04-11", "2024-04-11")).status, 201);
  await call.stop();
});

await part("T004", async () => {
  const call = await onDay(join(dir, "tags.json"));
  const a = await create(call, { name: "A", tags: [" Home ", "health", "HOME"] }), b = await create(call, { name: "B" });
  const tags = (value) => call("PATCH", b, { tags: value });
  const [first, second] = (await call("GET", "/api/habits")).json?.habits ?? [];
  is("T004 tags in capitals, doubled", first?.tags, ["home", "health"]);
  is("T004 the tags of a habit without any", second?.tags, undefined);
  is("T004 five tags and a double", (await tags(["e", "b", "a", "d", "c", "E"])).habit.tags, ["e", "b", "a", "d", "c"]);
  is("T004 six tags", (await tags(["a", "b", "c", "d", "e", "f"])).status, 400);
  is("T004 tags that are no list", (await tags("a")).status, 400);
  for (const blank of ["", " "]) is(`T004 the tag ${JSON.stringify(blank)}`, (await tags(["a", blank])).status, 400);
  await tags(["home", "Übung"]);
  is("T004 the tags after a new name", (await call("PATCH", b, { name: "B2" })).habit.tags, ["home", "übung"]);
  for (const [tag, want] of [["health", ["A"]], ["HOME", ["A", "B2"]], ["hom", []], ["ÜBUNG", ["B2"]]]) {
    is(`T004 the habits with the tag ${tag}`, names(await call("GET", `/api/habits?tag=${encodeURIComponent(tag)}`)), want);
  }
  is("T004 tags removed", (await call("PATCH", a, { tags: [] })).habit.tags, undefined);
  await call.stop();
});

await part("T005", async () => {
  const file = join(dir, "order.json"), call = await onDay(file);
  const a = await create(call, { name: "A" }), b = await create(call, { name: "B", tags: ["home"] }), c = await create(call, { name: "C" });
  const move = (habit, position) => call("PUT", `${habit}/position`, { position });
  await call("PATCH", a, { archived: true });
  is("T005 the last moved to the front", names(await move(c, 0)), ["C", "A", "B"]);
  is("T005 the first moved to the middle", names(await move(c, 1)), ["A", "C", "B"]);
  is("T005 the first moved to the end", names(await move(a, 2)), ["C", "B", "A"]);
  for (const position of [3, -1, "0"]) is(`T005 the place ${JSON.stringify(position)} of three`, (await move(b, position)).status, 400);
  is("T005 a habit that isn't there", (await move("/api/habits/nope", 0)).status, 404);
  await tick(call, b, ["2024-02-29"]);
  await call("PUT", `${b}/days/2024-02-29/note`, { note: "kept" });
  await call("POST", `${b}/pauses`, { from: "2024-03-01", to: "2024-03-02" });
  await create(call, { name: "D" });
  await call.stop();
  const again = await main(file), list = await again("GET", "/api/habits");
  is("T005 the order after a restart", names(list), ["C", "B", "A", "D"]);
  const { notes, pauses, tags } = list.json?.habits?.find((h) => h.name === "B") ?? {};
  is("notes, pauses and tags after a restart", [notes, pauses, tags], [{ "2024-02-29": "kept" }, [{ from: "2024-03-01", to: "2024-03-02" }], ["home"]]);
  await again.stop();
});

await part("T006", async () => {
  const call = await onDay(join(dir, "month.json"));
  const habit = await create(call, { goal: 3 });
  await tick(call, habit, ["2024-01-29", "2024-01-30", "2024-01-31", "2024-02-01", "2024-02-02", "2024-02-03", "2024-02-05", "2024-02-06",
    "2024-02-07", "2024-02-12", "2024-02-29", "2024-03-01", "2024-03-02", "2024-03-03", "2024-03-04", "2024-03-05"]);
  await call("POST", `${habit}/pauses`, { from: "2024-02-12", to: "2024-02-13" });
  const month = async (name, of = habit) => {
    const { stats: s } = (await call("GET", `${of}/months/${name}`)).json ?? {};
    return s && [s.month, s.done, s.planned, s.bestWeek && [s.bestWeek.start, s.bestWeek.done], s.mostMissed && [s.mostMissed.weekday, s.mostMissed.missed]];
  };
  const what = "[month, done, planned, best week, missed most] of";
  // Three days in each of two weeks, the first of which has three more in January. The 29th is done; the 12th is ticked, but in the pause.
  is(`T006 ${what} a February with 29 days`, await month("2024-02"), ["2024-02", 7, 12, ["2024-01-29", 3], ["sunday", 4]]);
  // Every weekday was missed twice before today, which is a Wednesday and isn't over.
  is(`T006 ${what} the month that runs`, await month("2024-03"), ["2024-03", 5, 13, ["2024-02-26", 3], ["monday", 2]]);
  is(`T006 ${what} a month before the first tick`, await month("2023-12"), ["2023-12", 0, 13, null, ["friday", 5]]);
  // Five Mondays, two of them in a pause; five Tuesdays, two of them done; five Wednesdays, the last of them the 31st. With a goal of 7 every day is planned.
  const other = await create(call, { goal: 7 });
  await tick(call, other, ["2024-01-02", "2024-01-09"]);
  for (const day of ["2024-01-01", "2024-01-08"]) await call("POST", `${other}/pauses`, { from: day, to: day });
  is(`T006 ${what} a month of 31 days with pauses`, await month("2024-01", other), ["2024-01", 2, 29, ["2024-01-01", 1], ["wednesday", 5]]);
  is(`T006 ${what} a month to come`, await month("2024-04"), ["2024-04", 0, 13, null, null]);
  for (const bad of ["2024-13", "2024-2"]) is(`T006 the month ${bad}`, (await call("GET", `${habit}/months/${bad}`)).status, 400);
  await call.stop();
});

end();
