// api.git: typed git operations (specs 017, 114, 227), and pull requests through the git host's API (specs 114, 134, 172, 200).
import type { Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import { pacer } from "../../events/slices.ts";
import { fullName, type ForgeRepo } from "../../net/forge.ts";
import { type Asked } from "../../net/forgeclient.ts";
import { HttpException } from "../../net/httpclient.ts";
import { asBool, asInt, asText, at, items } from "../../net/jsonfields.ts";
import { suggestedSecret, unmapped } from "../../process/forge.ts";
import * as Git from "../../process/gitoperations.ts";
import { OperationException } from "../../process/operationexception.ts";
import { endAfter, type ProcessResult } from "../../process/runner.ts";
import type { Target } from "../../security/filepolicy.ts";
import type { Kind } from "../../security/operation.ts";
import { endedLate, goesOn, type Left } from "../../process/gitclosing.ts";
import { MAX_BYTES, stampOf, type Checkpoints } from "../checkpoints.ts";
import { lock } from "../filelocks.ts";
import { ApiError, json, message, type Answer, type Call } from "./call.ts";
import { MAX_DELETE_FILES } from "./files.ts";

const GITHUB = "github.com";
/** What changes files on disk, as far as is known without the call's end. */
const CHANGES_FILES = new Set(["switch", "pull", "restore", "clone"]);

/** Spec 227: saves the files that a git restore is about to change, as every other change of a file is saved. */
class GitUndo implements Git.Undo {
  readonly maxFiles = MAX_DELETE_FILES;
  readonly maxBytes = MAX_BYTES;
  /** Each file and what the disk said of it right before it was saved. */
  readonly #files = new Map<string, string | null>();
  /** Those that this call saved first; a file saved earlier in the turn keeps that copy whatever git does. */
  readonly #saved = new Set<string>();
  /** The files git changed, by name. */
  changed: readonly string[] = [];
  /** Lets go of the files, which no other agent changes until git is done with them. */
  #letGo: () => void = () => {};
  constructor(private readonly c: Call, private readonly checkpoints: Checkpoints) {}

  changedSince(file: string): Promise<boolean> { return this.checkpoints.changedSince(this.c.turn, P.resolve(this.c.root, file)); }
  async save(names: readonly string[]): Promise<void> {
    const turn = pacer(), all: Target[] = [];
    for (const n of names) {
      await turn();
      all.push(this.c.s.files.write(n));
    }
    this.#letGo = await lock(all.map(t => t.path), this.c.signal);
    try {
      for (const t of all) {
        this.c.live();
        const stamp = stampOf(t.path);
        if (await this.checkpoints.beforeChange(this.c.turn, t.path, t.display)) this.#saved.add(t.path);
        this.#files.set(t.path, stamp);
      }
      this.checkpoints.gitStarts(this.#files);
    } catch (e) {
      // git doesn't start without every copy, so none is needed. Why the save ended counts, above all that the user stopped it.
      await this.checkpoints.unchanged(this.c.turn, this.#files.keys(), this.#saved).catch((x: unknown) => { (e as Error).cause ??= x; });
      throw e;
    }
  }
  async settle(end: Promise<void> | null): Promise<number | "undone"> {
    const changed = await this.checkpoints.settle(this.c.turn, this.#files, this.#saved, this.c.signal, end);
    this.changed = changed ?? [];
    return changed?.length ?? (end === null ? "undone" : -1);
  }
  done(): void { this.#letGo(); }
}

export async function git(c: Call, request: string | null): Promise<Answer> {
  const { files, git, checkpoints = null } = c.s, undo = checkpoints && new GitUndo(c, checkpoints), hidden = (p: string): boolean => files.hidden(p);
  if (!git) throw new ApiError("git is not installed");
  const a = await c.args(request), kind = Git.kind(a), op = asText(a["op"]);
  c.lookup = "git " + op;
  // The new folder must pass the file policy like any write (spec 017), as the agent wrote it too: the target has its links resolved, and a .jharness that is a
  // link is off limits by its name.
  const mayPlace = (): void => { const target = git.cloneTarget(a); for (const p of [asText(a["dir"], target), target]) files.write(p); };
  if (op === "clone") mayPlace();
  // Spec 114: staging and unstaging only record files as they are, so project configuration may be staged.
  const stages = op === "add" || op === "restore" && asBool(a["staged"]), brings = CHANGES_FILES.has(op) && !stages, turn = pacer();
  Git.checkCount(a["paths"]);
  for (const p of items(a["paths"])) {
    await turn();
    c.live();
    files[kind !== "git-write" ? "read" : stages ? "stage" : "write"](asText(p, "null"));
  }
  if (op === "pr") return pullRequest(c, git, a, kind, hidden);
  if (Git.pullRead(a)) return pullRead(c, git, a, kind, hidden);
  // After the path checks, since for add and restore it lists the files (spec 227). For fetch, pull and push this reads the remote's URL, and refuses remotes
  // without HTTPS and offline mode.
  const asked = await c.outside(() => git.question(a, hidden, undo));
  let left: Left | null = null;
  /** What the call's result can't tell a turn that the user stops, for its event; `git.restored` are files that /undo brings back. */
  const noted = ({ op, stopped, running, files, user, agent, later = user }: Left): Fields => {
    const restored = undo?.changed ?? [];
    if (!stopped && !files && restored.length === 0 && !c.late) return {};
    const said = !c.late ? { user, agent } : stopped ? { user: later, agent } : endedLate(op);
    if (files) checkpoints?.gitChangedFiles(c.turn, op);
    return { git: { op, ...c.late && { call: c.id }, stopped, ...running && { running }, files,
      ...(stopped || c.late) && { left: said.user, leftForAgent: said.agent }, ...restored.length > 0 && { restored: [...restored] } } };
  };
  const ran = async (): Promise<string> => {
    // Spec 136: undo doesn't move a fast-forwarded branch back; its note names the op, and the result names the old commit.
    if (kind === "git-write") await checkpoints?.touchedGit(c.turn, op === "switch" && asBool(a["update"]) ? "switch with update" : op);
    let r: ProcessResult;
    // The question comes along: git does what it said, or nothing.
    try { r = await c.outside(() => git.run(a, hidden, undo, asked, l => { left = l; }, mayPlace)); }
    catch (e) {
      // One that couldn't be ended may still bring files.
      if (brings) void endAfter(e)?.then(() => c.s.links?.changed());
      throw e;
    } finally {
      undo?.done();
      if (brings) c.s.links?.changed();
    }
    // Spec 134: a missing or refused token says how the user fixes it, to the agent and in the user's view.
    const hint = r.exitCode !== 0 && Git.network(a) ? await c.outside(() => git.credentialHint(a, r)) : null;
    if (hint) credentialsNeeded(c, hint);
    return Git.toJson(r, hint?.message ?? null);
  };
  return c.run(kind, asked.text, a, async () => {
    if (kind !== "git-write") return ran();
    // One git at a time may write, from the check that it does what its question said to its end: else what another agent adds in between is committed too.
    // It is asked for before the files' own locks, which a restore takes, and whoever has one of those never waits for this one.
    return c.heard(async () => {
      const letGo = await lock(["git " + c.root], c.signal);
      try { return await ran(); }
      finally { letGo(); }
    }, 0, () => noted(goesOn(op, brings)));
  }, () => left ? noted(left) : {});
}

/** Spec 134: a git or git host's call failed for want of a token, or with one that was refused. Names the target, key and secret's name only. */
function credentialsNeeded(c: Call, h: { op: string; target: string; key?: string | null; secret?: string | null; refused: boolean; notice: string }): void {
  c.publish("git.credentials_needed", {
    op: h.op, refused: h.refused, notice: h.notice, target: h.target, ...h.key != null && { key: h.key }, ...h.secret != null && { secret: h.secret },
  });
}

/**
 * Spec 114: opens a pull request. It asks as a git write, and what is posted is the very request the question was made from. Spec 135: the result
 * has `exitCode` 0 and an `output` line, as other git results do; a refusal throws. Spec 172: the remote's host picks the adapter.
 */
async function pullRequest(c: Call, git: Git.GitOperations, a: Fields, kind: Kind, hidden: (p: string) => boolean): Promise<Answer> {
  let p: Git.PullRequest;
  try { p = await c.outside(() => git.pullRequest(a, hidden)); }
  catch (e) {
    const u = e instanceof OperationException ? unmapped(message(e)) : null;
    if (u) {
      // Spec 134: the agent's message names the keys, the user's view the short form.
      const secret = suggestedSecret(u.target.split("/", 1)[0]!);
      credentialsNeeded(c, {
        op: "pr", target: u.target, refused: false,
          notice: `opening a ${u.noun} on ${u.target} needs a ${u.product} token: add "git": {"credentials": {"${u.target}": "${secret}"}}`
          + ` to ~/.jharness/settings.json, put ${secret} in ~/.jharness/secrets (0600) or the environment, and restart JHarness`,
      });
    }
    throw e;
  }
  const { http } = c.s, { forge, repo } = p, source = git.tokenSource(repo);
  if (!http) throw new ApiError("pull requests need network access, which this session doesn't have");
  return c.run(kind, Git.pullRequestText(p), a, async () => {
    let r: Fields;
    try { r = await c.outside(() => http.forges().open(to(c, git, a, p, git.token(repo)), p)); }
    catch (e) {
      if (isRefusal(e)) credentialsNeeded(c, {
        op: "pr", target: `${repo.host}/${fullName(repo)}`, refused: true,
          notice: `${forge.product} refused the ${forge.noun} on ${fullName(repo)} (HTTP ${e.status})`
          + ` with ${source}: check it hasn't expired and has ${forge.permissions}; after changing it, restart JHarness`,
      });
      throw e;
    }
    const created = { repository: asText(r["repository"]), number: asInt(r["number"]), url: asText(r["url"]), base: p.base, head: p.head };
    if (forge.kind === "github" && repo.host === GITHUB) c.publish("github.pr_created", created);
    // Spec 172: every other host, with its kind and host.
    else c.publish("git.pr_created", { ...created, provider: forge.kind, host: repo.host });
    return json(r);
  });
}
const isRefusal = (e: unknown): e is HttpException => e instanceof HttpException && (e.status === 401 || e.status === 403);
const to = (c: Call, git: Git.GitOperations, a: Fields, { forge, repo }: { forge: Asked["forge"]; repo: ForgeRepo }, token: string | null): Asked =>
  ({ forge, repo, token, source: git.tokenSource(repo), timeout: git.timeout(a), signal: c.signal });

/**
 * Spec 200: prList and prView read pull requests through the API of the remote's host with the git host's token (none if the user mapped none). Git reads: they
 * don't ask, and plan mode allows them; offline mode refuses them.
 */
async function pullRead(c: Call, git: Git.GitOperations, a: Fields, kind: Kind, hidden: (p: string) => boolean): Promise<Answer> {
  const p = await c.outside(() => git.pullTarget(a, hidden)), { forge, repo } = p, { http } = c.s, at_ = `${repo.host}/${fullName(repo)}`;
  if (!http) throw new ApiError("reading pull requests needs network access, which this session doesn't have");
  return c.run(kind, Git.pullTargetText(p), a, async () => {
    const token = git.token(repo), asked = to(c, git, a, p, token);
    let r: Fields;
    try { r = await c.outside(() => p.op === "prList" ? http.forges().list(asked, p.max) : http.forges().view(asked, p.number)); }
    catch (e) {
      if (isRefusal(e)) credentialsNeeded(c, {
        op: p.op, target: at_, refused: token !== null,
          notice: `${forge.product} refused reading ${forge.noun}s on ${fullName(repo)} (HTTP ${e.status}) with ${asked.source}`
          + (token === null ? `: map a token for ${at_} in git.credentials` : ": check it hasn't expired and can read the repository")
            + "; after changing it, restart JHarness",
      });
      throw e;
    }
    const about = { provider: forge.kind, host: repo.host, repository: fullName(repo) };
    if (p.op === "prList") c.publish("git.pr_listed", { ...about, count: asInt(r["count"]), truncated: asBool(r["truncated"]) });
    else c.publish("git.pr_viewed", {
      ...about, number: asInt(r["number"]), state: asText(r["state"]), checks: asText(at(r, "checks", "state")), review: asText(at(r, "review", "state")),
    });
    return json(r);
  });
}
