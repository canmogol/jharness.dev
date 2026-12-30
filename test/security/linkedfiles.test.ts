// Spec 254 (D-257): the list of what deny-listed links lead to, and the file policy's answers with files on it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, everyCallRefused, file, link, refusal, refused, SecondPath, temp } from "../support/help.ts";

afterEach(cleanUp);
const SAYS = "is hidden from the agent and from every process";

describe("the list", () => {
  test("for a new deny list only what a link that is still denied led to stays, told of by that link (spec 258)", () => {
    const l = new LinkedFiles();
    for (const [path, link] of [["/w/a", ".env"], ["/w/a", "x.key"], ["/w/a", ".env"], ["/w/b", ".env"], ["/w/c", "x.key"]] as const) l.add(path, link);
    expect(l.all()).toEqual([{ path: "/w/a", link: ".env" }, { path: "/w/b", link: ".env" }, { path: "/w/c", link: "x.key" }]);
    l.keep(link => link === "x.key");
    expect(l.all()).toEqual([{ path: "/w/a", link: "x.key" }, { path: "/w/c", link: "x.key" }]);
    expect([l.over("/w/a/in"), l.over("/w/b"), l.size]).toEqual([{ path: "/w/a", link: "x.key" }, null, 2]);
    l.keep(() => false);
    expect([l.over("/w/a"), l.over("/w/c"), l.size]).toEqual([null, null, 0]);
  });
  test("a folder counts with all that it holds, and nothing beside it", () => {
    const l = new LinkedFiles();
    expect(l.over("/w/keys/a.txt")).toBeNull();
    l.add("/w/keys", ".env");
    for (const p of ["/w/keys", "/w/keys/a.txt", "/w/keys/in/new.txt", "/w/x/../keys/a.txt"]) expect(l.over(p), p).toEqual({ path: "/w/keys", link: ".env" });
    for (const p of ["/w", "/w/keys2", "/w/keys2/a.txt", "/keys", "/"]) expect(l.over(p), p).toBeNull();
  });
  test("the first link found for a file stays its link", () => {
    const l = new LinkedFiles();
    l.add("/w/a.txt", ".env");
    l.add("/w/b/../a.txt", "b.key");
    expect(l.all()).toEqual([{ path: "/w/a.txt", link: ".env" }]);
  });
  test("names count in any spelling, and two files of one spelling stay two", () => {
    const l = new LinkedFiles();
    l.add("/w/Stra\u00dfe.txt", "1.key");
    l.add("/w/a.txt", "2.key");
    l.add("/w/A.txt", "3.key");
    expect(l.over("/w/STRASSE.TXT")?.link).toBe("1.key");
    expect(l.over("/W/A.TXT")?.link).toBe("2.key");
    expect([l.size, ...l.all().map(x => x.path)]).toEqual([3, "/w/Stra\u00dfe.txt", "/w/a.txt", "/w/A.txt"]);
  });
});

describe("the file policy", () => {
  let ws: string, mount: string, linked: LinkedFiles, files: FilePolicy;
  beforeEach(() => {
    const t = temp();
    [ws, mount] = [dir(t, "ws"), dir(t, "docs")];
    for (const f of ["cfg/dev.txt", "cfg/other.txt", "keysdir/in/a.txt", "keysdir2/a.txt"]) file(`${ws}/${f}`);
    for (const f of ["m.txt", "n.txt"]) file(`${mount}/${f}`);
    link(ws + "/pub.txt", "cfg/dev.txt");
    link(ws + "/lnk", "keysdir");
    files = new FilePolicy(new Workspace(ws), { mounts: [mount], home: dir(t, "home"), linked: linked = new LinkedFiles() });
  });
  const isRefused = (...paths: string[]): void => {
    for (const p of paths) {
      if (p.startsWith(mount)) refused(() => files.read(p), p, SAYS);
      else everyCallRefused(files, p, SAYS);
      expect(files.hidden(p), p).toBeTrue();
    }
  };
  const isOpen = (...paths: string[]): void => {
    for (const p of paths) {
      files.read(p);
      expect(files.hidden(p), p).toBeFalse();
    }
  };

  test("an empty list hides nothing", () => {
    isOpen("cfg/dev.txt", "keysdir/in/a.txt", "pub.txt", "lnk/in/a.txt", mount + "/m.txt");
    expect(files.keepsFolder("cfg/dev.txt")).toBeFalse();
  });
  test("what is on it is refused by every call, by every name", () => {
    linked.add(ws + "/cfg/dev.txt", ".env");
    linked.add(ws + "/keysdir", "a.key");
    linked.add(mount + "/m.txt", "b.key");
    isRefused("cfg/dev.txt", "./cfg//dev.txt", "cfg/../cfg/dev.txt", ws + "/cfg/dev.txt", "CFG/Dev.txt", "pub.txt", "keysdir", "keysdir/in/a.txt",
      "keysdir/new.txt", "lnk/in/a.txt", mount + "/m.txt");
    isOpen("cfg", "cfg/other.txt", "keysdir2/a.txt", mount, mount + "/n.txt");
    expect(files.hiddenAt(ws + "/cfg/dev.txt")).toBeTrue();
    expect(files.readsPlain(ws + "/cfg/dev.txt")).toBeFalse();
  });
  test("the agent isn't told of the link", () => {
    linked.add(ws + "/cfg/dev.txt", ".env");
    expect(refusal(() => files.read("cfg/dev.txt"), "read")).toBe("cfg/dev.txt " + SAYS + ", like the files on the deny list");
  });
  test("a refusal names what was asked for, not where a link leads, in a mount either", () => {
    link(ws + "/note.txt", mount + "/m.txt");
    link(ws + "/a.key", mount + "/n.txt");
    linked.add(mount + "/m.txt", "b.key");
    const [note, key, env] = ["note.txt", "a.key", "env.txt"].map(n => `${ws}/${n}`) as [string, string, string];
    expect(refusal(() => files.read(note), "read")).toBe(`${note} ${SAYS}, like the files on the deny list`);
    expect(refusal(() => files.read(key), "a denied link, before any walk")).toStartWith(key + " is on the deny list");
    file(mount + "/.env");
    link(env, mount + "/.env");
    expect(refusal(() => files.read(env), "read")).toStartWith(env + " is on the deny list");
  });
  test("only what nothing else hides is told of", () => {
    const told: string[] = [];
    linked.onHide = l => { told.push(l.link); };
    link(ws + "/x.key", "cfg/dev.txt");
    linked.add(ws + "/cfg/dev.txt", "x.key");
    linked.add(ws + "/.env", "y.key");
    expect(["x.key", ".env", "cfg/other.txt", "cfg"].map(p => files.hidden(p))).toEqual([true, true, false, false]);
    refused(() => files.read("x.key"), "a denied link");
    files.keepsFolder("x.key");
    expect(told).toEqual([]);
    files.hidden("cfg/dev.txt");
    refused(() => files.read("pub.txt"), "read");
    files.keepsFolder("cfg/dev.txt");
    expect(told).toEqual(["x.key", "x.key", "x.key"]);
  });
  test("a folder that holds one is kept for it, and is no less open itself", () => {
    linked.add(ws + "/cfg/dev.txt", ".env");
    files.stage("cfg");
    files.delete("cfg");
    expect(["cfg", "cfg/other.txt", "cfg/dev.txt", "CFG/DEV.txt", "pub.txt"].map(p => files.keepsFolder(p))).toEqual([false, false, true, true, true]);
  });
  test("a link on the list is refused by its own name also when it leads elsewhere by now", () => {
    linked.add(ws + "/pub.txt", ".env");
    linked.add(ws + "/cfg/dev.txt", ".env");
    rmSync(ws + "/pub.txt");
    link(ws + "/pub.txt", "cfg/other.txt");
    isRefused("pub.txt", ws + "/pub.txt");
    isOpen("cfg/other.txt");
    rmSync(ws + "/pub.txt");
    isRefused("pub.txt", "cfg/dev.txt");
  });
  test("a search is told to pass over the first hundred of them, in the workspace only", () => {
    const before = files.hiddenPlaces();
    linked.add(mount + "/m.txt", ".env");
    for (let i = 0; i < 150; i++) linked.add(`${ws}/d/${i}.txt`, ".env");
    expect(files.hiddenPlaces()).toEqual([...before, ...Array.from({ length: 99 }, (_, i) => `${ws}/d/${i}.txt`)]);
  });
  test("both paths macOS shows a folder at are one", () => {
    const second = new SecondPath(ws);
    try {
      second.show();
      linked.add(ws + "/cfg/dev.txt", ".env");
      isRefused(second.of(ws + "/cfg/dev.txt"));
      isOpen("cfg/other.txt");
    } finally { second.close(); }
  });
});
