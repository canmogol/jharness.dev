// Opens a session (spec 228): each step waits only as long as the opening goes on, and what is made is kept in the Opening, which takes it down again when a
// step fails or the user breaks it off. What a setting names and isn't there (a secret, a git host's kind) stops it before anything runs.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { readablePaths } from "../config/processsettings.ts";
import { linkNotice } from "../config/projectfolder.ts";
import { load as loadSecrets, type Lookup, type Secrets } from "../config/secrets.ts";
import { projectFile, type Settings } from "../config/settings.ts";
import * as Themes from "../config/themes.ts";
import { heapWithin, lacksEngine, type Options as EngineOptions } from "../engine/engine.ts";
import { BodyLog } from "../events/bodylog.ts";
import { EventBus, newSessionId, type Event, type Origin } from "../events/bus.ts";
import { instant, SYSTEM, type HostClock } from "../events/clock.ts";
import * as Environment from "../events/environment.ts";
import type { HostType } from "../events/eventtypes.ts";
import * as F from "../events/files.ts";
import type { Fields } from "../events/json.ts";
import { limitNow } from "../events/memorylimit.ts";
import { pathFor, SessionLog } from "../events/sessionlog.ts";
import { Breath } from "../events/slices.ts";
import type { ApiServices } from "../host/apiservices.ts";
import * as Checkpoints from "../host/checkpoints.ts";
import * as KeptTexts from "../host/kepttexts.ts";
import { agentEngine, runJs } from "../host/hostapi.ts";
import type { ModelProvider } from "../llm/modelprovider.ts";
import { create } from "../llm/modelproviders.ts";
import { LanguageServers } from "../lsp/languageservers.ts";
import { McpServers } from "../mcp/mcpservers.ts";
import { requestsOf } from "../net/decisionreviewer.ts";
import { stopProxy } from "../net/httpclient.ts";
import { HttpOperations } from "../net/httpoperations.ts";
import { selfBridgeCommand } from "../process/bridge.ts";
import { BuildOperations, findOnPath } from "../process/buildoperations.ts";
import { ChildSandbox, noEngine } from "../process/childsandbox.ts";
import { confined } from "../process/confined.ts";
import { resolve as resolveProgram, type Executable } from "../process/executables.ts";
import { GitOperations } from "../process/gitoperations.ts";
import { sweep } from "../process/clonefolder.ts";
import { ProxyRoute, sessionPolicy } from "../process/policy.ts";
import { ProcessRunner } from "../process/runner.ts";
import { search as makeSearch } from "../process/search.ts";
import * as Tools from "../process/tooldefinitions.ts";
import { FilePolicy } from "../security/filepolicy.ts";
import { BACKGROUND_ALWAYS, modeOf, NOBODY_ALWAYS, noPrompter, PermissionEngine, stricter, Unattended, type PermissionGate, type Prompter } from "../security/permissions.ts";
import { ProjectRules } from "../security/projectrules.ts";
import { Workspace } from "../security/workspace.ts";
import type { AgentDefinition } from "./agentdefinition.ts";
import { AgentLoop } from "./agentloop.ts";
import { AgentStore } from "./agentstore.ts";
import { BranchWatch } from "./branchwatch.ts";
import { Checks } from "./checks.ts";
import { CommandStore } from "./commandstore.ts";
import { DefinitionDeny } from "./denieddefinitions.ts";
import { FolderInstructions } from "./folderinstructions.ts";
import { FunctionLibrary } from "./functionlibrary.ts";
import { FunctionStore } from "./functionstore.ts";
import { pluginAgent, toolsGate } from "./gates.ts";
import { HookRunner } from "./hookrunner.ts";
import { LinkWalk, tellsOfLinks } from "./linkwalk.ts";
import { memoryNotice } from "./memorynotice.ts";
import { MountStore, tooWide } from "./mountstore.ts";
import { Opening } from "./opening.ts";
import { PlanState } from "./planstate.ts";
import { probe } from "./pluginrun.ts";
import { plugins } from "./pluginrunner.ts";
import { PluginStore } from "./pluginstore.ts";
import { Protection } from "./protection.ts";
import { cantWork, instructionsEvent, Session } from "./session.ts";
import { forges, gitTokens, mcpSecrets, reviewerKey, startProxy, tellShortSecrets } from "./sessionnetwork.ts";
import type { PluginsFactory, SubagentsFactory } from "./sessionparts.ts";
import { SessionModels, type SettingsSource } from "./sessionmodels.ts";
import { ReviewerSwitch, reviewing as makeReviewing } from "./sessionreviewer.ts";
import { readState, save, type Resume } from "./sessionstate.ts";
import * as SessionTemp from "./sessiontemp.ts";
import { SkillLibrary } from "./skilllibrary.ts";
import { SkillStore } from "./skillstore.ts";
import { subagents } from "./subagentrunner.ts";
import * as SystemPrompt from "./systemprompt.ts";
import { TurnCounter } from "./turncounter.ts";

/** Makes the main agent's provider once the bus is there. */
export type ProviderFactory = (bus: EventBus, origin: () => Origin) => ModelProvider;
export interface SessionOptions {
  readonly home: string;
  readonly workspace: string;
  readonly settings: Settings;
  /** The files that the settings came from, for /extensions reload; without them it leaves the models as they are. */
  readonly source?: SettingsSource;
  /** The model profile to start on; without it the settings' default. */
  readonly profile?: string | null;
  /** Instead of a profile: a replay, or a test's. */
  readonly provider?: ProviderFactory;
  /** Who answers the questions; without one nobody does (-p). */
  readonly prompter?: Prompter | null;
  /** For tests: decides everything instead of the settings' mode, the project's rules and the prompter. */
  readonly gate?: PermissionGate;
  /** Whether the project is trusted (D-011). */
  readonly trusted?: boolean;
  /** The custom agent to run as (spec 025). */
  readonly agent?: AgentDefinition | null;
  /** The hashes of a trusted project's tool files that the user confirmed (D-066); null leaves its tools out. Without it those that are there now count. */
  readonly projectTools?: ReadonlyMap<string, string> | null;
  /** Whether a person can switch to a subagent to answer a held question (the terminal UI, spec 033). */
  readonly interactive?: boolean;
  /** A saved session to go on with, or to fork (spec 043); from sessionstate.ts's `find`. */
  readonly resume?: Resume | null;
  /** Whether plugins load (the terminal UI without --no-plugins). */
  readonly plugins?: boolean;
  readonly opening?: Opening;
  /** Gets every event from the session's first on. */
  readonly listener?: (e: Event) => void;
  /** For tests: other subagents and plugins than the usual ones, or none. */
  readonly subagents?: SubagentsFactory | null;
  readonly pluginRunner?: PluginsFactory | null;
  readonly clock?: HostClock;
  readonly env?: Lookup;
  readonly engine?: EngineOptions;
  /** For tests: another program for the local reviewer's model, or why there is none. */
  readonly modelHelper?: (workspace: string) => Executable | string;
}

/** How long a start waits at most for the files that deny-listed links lead to. */
const LINKS_MS = 500;

/** Opens a session. When it fails, or is broken off through its Opening, nothing of it is left. */
export async function openSession(o: SessionOptions): Promise<Session> {
  const opening = o.opening ?? new Opening();
  try {
    const s = await build(o, opening);
    opening.finish();
    return s;
  } catch (e) {
    await opening.close();
    // Whatever the step that was broken off made of it.
    throw opening.ended ? opening.signal.reason : e;
  }
}

async function build(o: SessionOptions, opening: Opening): Promise<Session> {
  opening.check();
  // Little waits for long before the sandbox's checks, so others get their turn here and there: a signal, or a server's first bytes.
  const breath = new Breath(), pause = async (): Promise<void> => { await breath.take(); opening.check(); };
  let { resume = null } = o;
  const { home, settings, trusted = false, agent = null, prompter = null, clock = SYSTEM, interactive = false } = o,
    engineOptions = o.engine ?? {};
  const ws = new Workspace(o.workspace), workspace = ws.root, at = { home, workspace, trusted },
    // Spec 258: a broken file of protected files stops the start before anything is made.
    protection = new Protection(home, workspace, settings.files, () => onSpent());
  const readSecrets = (): Secrets => loadSecrets(home, o.env ?? Environment.get), secrets = readSecrets(), lookup: Lookup = n => secrets.get(n), tokens = gitTokens(settings, secrets);
  const knownForges = forges(settings), key = reviewerKey(settings, secrets), models = new SessionModels({ home, workspace, profiles: settings.models, secrets, readSecrets,
    learn: values => bodies.secrets(values), source: o.source ?? null });
  models.main = o.provider ? null : models.entry(o.profile ?? null);
  const first = models.main?.profile ?? null;

  // ---- The log first, so that all that follows is in it
  if (resume !== null && resume.state.workspace !== workspace) throw new Error(`session ${resume.state.session} belongs to ${resume.state.workspace}, not ${workspace}`);
  // --resume goes on in the same session: its log, its id, its checkpoints (spec 043).
  let id = resume !== null && !resume.fork ? resume.state.session : newSessionId();
  while ((resume === null || resume.fork) && F.isThere(pathFor(home, workspace, id))) id = newSessionId();
  const bus = new EventBus(id), log = SessionLog.open(home, workspace, id), turns = new TurnCounter("main"), { origin } = turns;
  opening.keep(() => log.close());
  bus.subscribe(log.accept);
  const { kept, onEvent } = Session.keeping();
  bus.subscribe(onEvent);
  if (o.listener) bus.subscribe(o.listener);
  const publish = (type: HostType, body: Fields): void => { bus.publish(origin(), type, body); },
    notice = (text: string): void => publish("session.log_notice", { notice: text });
  // A project's deny list may be slow to match, by accident or not: the user hears once why files are hidden, and where to look.
  let told = false;
  const onSpent = (): void => {
    if (told) return;
    told = true;
    setImmediate(notice, `files.deny in ${projectFile(workspace)} takes too long to match. Files whose path takes more than its share of time count as hidden from`
      + " the agent and its processes. Shorter globs with fewer braces and stars in one glob help.");
  };
  // Spec 163: a log that can't write says so on the screen. Not at once, as it says it from inside a publish.
  log.onNotice(n => setImmediate(notice, n));
  if (!log.locked) notice("This session can't be locked, as the file system of ~/.jharness has no locks: don't open it in two programs at a time.");
  // The program that had the session may have saved another turn since it was looked for.
  if (resume !== null && !resume.fork) resume = { fork: false, state: await readState(home, workspace, id) ?? resume.state };
  // Spec 206 (D-235): its file is made only when a profile that logs bodies sends a request.
  const bodies = BodyLog.open(home, workspace, id);
  opening.keep(() => bodies.close());
  bodies.onNotice(n => setImmediate(notice, n));
  bodies.secrets([...Object.values(tokens), key]);

  // ---- The network and the model
  let { reviewer } = settings;
  const proxy = await startProxy(at, settings, prompter, bus, origin, () => models.allowed(), () => reviewer), requests = requestsOf(bus);
  opening.keep(() => { stopProxy(proxy.address); return proxy.close(); });
  const provider = o.provider?.(bus, origin) ?? create(first!, bus, origin, lookup, { bodies, clock, offline: settings.offline });
  opening.keep(() => { provider.cancel(); provider.close(); });
  await pause();
  const theme = Themes.resolve(home, settings.ui.theme), branch = new BranchWatch(workspace, bus, origin), { head } = branch;
  opening.keep(() => branch.close());
  publish("session.started", {
    workspace, provider: provider.provider, model: provider.model, trusted, offline: settings.offline, customAgent: agent?.name ?? "default",
      theme: theme.theme.name,
    ...provider.cacheTtl !== null && { promptCacheTtl: provider.cacheTtl }, ...first?.logBodies && { bodyLog: bodies.path },
    // Spec 121: so that the browser view can show a user's theme; checked #rrggbb values only.
    ...theme.theme.palette && { themeColors: theme.theme.colorsJson() }, ...agent && { agentSource: agent.source },
    branch: head?.name ?? null, detached: head?.detached ?? false,
  });
  // Its process takes longer to start than any step here to be done, so it starts now. It gets no code before all is ready.
  const engine = agentEngine("main", settings.sandbox.main, bus, origin, { onNotice: n => s.engineNotice(n), ...engineOptions });
  opening.keep(() => engine.close());
  opening.signal.addEventListener("abort", () => engine.cancel(), { once: true });
  await pause();
  const throughLinks = trusted ? linkNotice(home, workspace) : null;
  if (throughLinks !== null) notice(throughLinks);
  // Spec 193: those that children get.
  tellShortSecrets(bus, origin, [...settings.git.credentials.values(), ...mcpSecrets(settings.mcp)], secrets);
  // Spec 066: how much context the server loaded the model with.
  const contextNotice = await opening.during(provider.discoverContext());

  // ---- The OS sandbox and what runs in it. TEMP/tmp is the children's TMPDIR; TEMP/net has the proxy's socket and Maven's settings (D-049).
  const temp = SessionTemp.create();
  opening.keep(() => temp.close());
  const childTmp = join(temp.dir, "tmp"), net = join(temp.dir, "net");
  for (const d of [childTmp, net]) mkdirSync(d, { mode: 0o700 });
  // Its checks are processes that are waited for: the tools are read meanwhile. Should that fail, nobody asks for the sandbox any more.
  const sandboxPolicy = { ...sessionPolicy(workspace, childTmp, home), deny: protection, readable: readablePaths(settings.processes, home) };
  // Spec 271: what a JHarness that was killed left of its clones. Nothing waits for it, and what stays goes the next time.
  if (sandboxPolicy.state !== null) void sweep(sandboxPolicy.state).catch(() => {});
  // Spec 254: beside the checks, as what the prompt says of the workspace waits for it.
  const links = new LinkWalk(sandboxPolicy, notice);
  opening.keep(() => links.close());
  void links.fresh();
  const checking = childSandbox();
  checking.catch(() => {});
  await pause();
  async function childSandbox(): Promise<ChildSandbox> {
    // Specs 177 and 197: the deny list's files are hidden from children too, and on Linux they see these folders of the user's settings.
    const box = await ChildSandbox.detect(sandboxPolicy);
    if (!box.available) return box;
    const socket = join(F.toRealPath(net), "proxy.sock"), { user, password } = proxy.credentials;
    if (box.mechanism === "bubblewrap") await proxy.serveUnix(socket);
    return box.withProxy(new ProxyRoute(proxy.address.port, socket, user, password), selfBridgeCommand()).withCallers(c => proxy.credentialsFor(c).password);
  }

  // ---- Tools. The updates before the first start writes every shipped tool, so that it reports nothing (specs 060 and 149).
  const toolUpdates = Tools.updates(home);
  Tools.seed(home);
  await pause();
  const serverWrites = Tools.serverWrites(settings.mcp, settings.languageServers),
    projectTools = !trusted ? null : o.projectTools === undefined ? await opening.during(Tools.projectHashes(home, workspace)) : o.projectTools;
  const tools = await Tools.load(home, workspace, projectTools, serverWrites);
  await pause();
  const onPath = findOnPath(tools, workspace);
  await pause();

  const sandbox = await opening.during(checking);
  // Spec 247: only where children share the container's /proc, and where something holds JHarness from outside, does it say so.
  const held = confined();
  publish("sandbox.os", { mechanism: sandbox.mechanism, available: sandbox.available, tmp: sandbox.policy.tmp, ...!sandbox.available &&
    { reason: sandbox.reason }, ...sandbox.available && sandbox.proc === "shared" && { proc: "shared" }, ...held && { confined: { ...held } } });
  // The engine's processes start through bubblewrap too: without it no turn can do anything, and each would cost its price.
  const without = engineOptions.without ?? (engineOptions.program === undefined ? lacksEngine() : null)
    ?? (sandbox.mechanism !== "bubblewrap" ? null : await opening.during(sandbox.available ? sandbox.engineLacks() : noEngine()));
  engine.without = without;
  if (without !== null) notice(cantWork(without)!);
  // Such as in a service that covers parts of /proc: the first git or build would be the first to say so.
  else if (!sandbox.available) notice("Git, builds and other programs can't run here, though the agent's code can: " + sandbox.reason);
  // Spec 247: only where something limits the memory.
  const memory = limitNow(), heap = settings.sandbox.main.bytes("sandbox.MaxHeapMemory"), short = memoryNotice(memory, heap);
  if (memory !== null) publish("memory.limit", { limitBytes: memory.bytes, heapBytes: heapWithin(heap, memory), cgroup: memory.version });
  if (short !== null) notice(short);
  // Spec 201: it can't bind by descriptor.
  const binds = await sandbox.descriptorBindNotice();
  if (binds !== null) notice(binds);
  const { outputChars } = settings.timeouts, runner = new ProcessRunner(bus, origin, outputChars, sandbox),
    dictationRunner = new ProcessRunner(bus, () => ({ agent: "dictation", turn: 0 }), outputChars, sandbox);
  runner.onChanges = () => links.changed();
  opening.processes(runner);
  const git = resolveProgram("git", workspace), gitOperations = git && new GitOperations(runner, git, ws, { timeoutMs: settings.timeouts.process,
    maxMs: settings.timeouts.processMax, offline: settings.offline, tokens, secretNames: Object.fromEntries(settings.git.credentials), forges: knownForges });

  publish("tools.loaded", { tools: [...tools.tools.values()].map(({ name, source }) => ({ name, source })),
    ...tools.errors.size > 0 && { errors: Object.fromEntries(tools.errors) }, projectTools: projectTools !== null });
  const builds = new BuildOperations({ runner, workspace: ws, timeouts: settings.timeouts, trusted, tools, onPath, home,
    javaHome: Environment.get("JAVA_HOME") ?? null, offline: settings.offline });
  opening.keep(() => builds.close());
  builds.useProcessLimits(settings.processes.max, settings.processes.outputChars);
  // Spec 212 (D-248): the session's home too, so that its .jharness is out of reach as the user's is.
  const mounts = [...new Set(settings.files.mounts)].filter(m => {
    const wide = tooWide(m, home);
    if (wide !== null) notice(`files.mounts in the settings has a folder that isn't mounted: ${wide}`);
    return wide === null;
  });
  const files = new FilePolicy(ws, { mounts, list: protection, home, linked: sandboxPolicy.linked });
  files.onRefuse = protection.refused;
  files.linked.onHide = tellsOfLinks(workspace, notice);
  builds.useDenyList(protection, files.linked);
  const search = makeSearch(ws, runner, settings.timeouts, protection, () => files.mounts, { places: () => files.hiddenPlaces(),
    hidden: p => files.hidden(p) });

  // ---- Who decides. A custom agent's mode only makes the session stricter (spec 069).
  const startMode = stricter(modeOf(settings.permissions.mode), agent?.mode ? modeOf(agent.mode) : undefined);
  const permissions = o.gate ? null : new PermissionEngine(startMode, ProjectRules.load(home, workspace), Unattended.guard(prompter ?? noPrompter), bus,
    origin);
  const gate = o.gate ?? permissions!;
  const reviewing = new ReviewerSwitch({ permissions, settings: settings.reviewer, publish, start: () => {
    const now = { reviewer: { ...settings.reviewer, enabled: true }, models: settings.models },
      token = reviewerKey(now, secrets, "and start again with jharness --resume");
    // Spec 257: a server's that the settings disable and /reviewer on starts. It is allowed first.
    if (!reviewer.enabled && reviewer.url !== null) {
      bodies.secrets([token]);
      reviewer = now.reviewer;
      try { proxy.reload(); } catch (e) { reviewer = settings.reviewer; throw e; }
    }
    return makeReviewing(at, { settings: now, key: token, runner, bodies, bus, origin, requests, locate: o.modelHelper });
  } });
  opening.keep(() => reviewing.now?.helper?.close());
  const plans = new PlanState(bus, permissions, prompter, agent?.mode != null);
  const checkpoints = new Checkpoints.Checkpoints(Checkpoints.rootFor(home, workspace, id), workspace, bus, origin), days = settings.files.checkpointDays;
  checkpoints.hides = p => files.hiddenAt(p);
  // Before any are removed: what is told here is as new as today for the next line.
  const texts = KeptTexts.left(dirname(checkpoints.root), id, workspace, other => SessionLog.running(home, workspace, other));
  for (const { rel, path } of await opening.during(texts))
    notice(`JHarness ended while an edit gave files each other's names. If the text that ${rel} had then isn't under another name, it is in ${path}`);
  // Spec 057: other sessions' files for /undo go after files.checkpointDays.
  const pruned = await opening.during(Checkpoints.prune(home, workspace, id, days, Date.now(), opening.signal));
  if (pruned.sessions > 0) publish("checkpoints.pruned", { ...pruned, days });

  // ---- Servers, functions and skills
  const mcp = await opening.during(McpServers.start(settings.mcp, { runner, workspace, home, secrets: lookup }, bus, origin), late => late.close());
  opening.keep(() => mcp.close());
  // Spec 166 (D-202): they check the files that the agents change, and start only in a trusted project.
  const lsp = new LanguageServers({ settings: settings.languageServers, runner, workspace, home, trusted, bus, origin, readable: p => files.readsPlain(p),
    hidden: p => files.hiddenAt(p) });
  opening.keep(() => lsp.close());
  const definitionDeny = new DefinitionDeny({ ...settings.files, lines: protection.lines }, onSpent, { files: files.linked, workspace }), definitions = { ...at, deny: definitionDeny }, functions = new FunctionLibrary(definitions), skills = new SkillLibrary(definitions, bus, origin),
    folders = settings.folderInstructions ? new FolderInstructions(files, true) : null;

  const s = new Session({
    ...at, settings, secrets, bus, log, bodies, turns, clock, interactive, models, agent, permissions, startMode, ws, files, links, proxy, temp,
      childTmp,
    runner, dictationRunner, tools, toolUpdates, projectTools, builds, plans, functions, skills, definitionDeny, protection, folders, mcp, lsp, reviewing, theme, resumed: resume,
      contextNotice,
    branch, serverWrites, engineOptions: { without, ...engineOptions },
    pluginsOff: !o.plugins ? "plugins are off for this session (--no-plugins, or a -p run)"
      : !settings.plugins.enabled ? 'plugins are off in settings ("plugins": {"enabled": false})' : null,
  });
  s.owns(provider);
  protection.starts({ publish, definitions: definitionDeny, linked: files.linked, links, tellAgent: note => plans.addNote(note) });
  s.startNotices(kept);

  // ---- What each agent's calls get
  // Spec 025: a custom agent's own tools narrow the gate for its subagents and the hooks too, not for plugins.
  const narrowed = agent?.tools ? toolsGate(gate, agent.name, agent.tools) : gate;
  const base: ApiServices = { files, gate: narrowed, bus, origin, search, links, git: gitOperations, checkpoints, builds, mcp,
    http: new HttpOperations(bus, origin, settings.http, settings.timeouts) };
  s.hooks = await HookRunner.load(at, turns, base, (name, t) => s.engine(name, t, "subagent"), opening.signal);
  opening.keep(() => s.hooks.close());
  const hooks = s.hooks.any ? s.hooks : null;
  s.pluginServices = { ...base, gate, hooks, planning: plans };
  s.subagents = (o.subagents === undefined ? subagents() : o.subagents)?.(s) ?? null;
  s.services = { ...s.pluginServices, gate: narrowed, subagents: s.subagents, code: lsp.code };

  // ---- The main agent
  engine.functions = functions.sources;
  engine.skillHelpers = () => skills.helpers("main");
  // In a huge workspace the walk goes on beside the user's first prompt; the first call waits for its end.
  await opening.during(links.within(LINKS_MS));
  const looked = await opening.during(runJs(engine, "api.readContext()", { ...s.services, links: null }));
  const instructions = await s.readInstructions(s.profile, false), userMd = SystemPrompt.readMemory(join(home, ".jharness", "JHARNESS.md"));
  publish("instructions.loaded", { ...instructionsEvent(instructions), profile: s.profile });
  s.promptParts = { context: looked.status === "ok" ? looked.value : null, instructions, userMd, tools: await s.toolsText() };
  engine.helpers = agent?.helpers ?? null;
  const loop = s.loop = new AgentLoop({ provider, engine, services: s.services, turns, system: await s.systemPrompt(s.promptParts),
    maxSteps: agent?.maxSteps ?? settings.agent.maxSteps, resultChars: outputChars, tracksStops: true, clock });
  models.inUse = () => s.profilesInUse();
  loop.checkpoints = checkpoints;
  loop.autoCompact = settings.agent.autoCompact;
  loop.compactAt = settings.agent.compactAt;
  loop.letGoAt = settings.agent.letGoAt;
  loop.around = s.around;
  loop.stopHook = hooks;
  if (folders) {
    bus.subscribe(folders.onEvent);
    folders.register("main", () => s.instructions.listed);
    loop.folders = folders;
  }
  // Spec 164: an untrusted project's checks never reach these settings (D-043).
  if (settings.checks.afterEdit.length > 0 || settings.checks.beforeDone.length > 0) loop.checks = new Checks(settings.checks, bus, origin);
  loop.stepFeedback = { beginStep: a => lsp.beginStep(a), afterStep: (who, step) => lsp.afterStep(who, step) };
  loop.notes = () => [plans.note(), s.subagents?.drainFinished() ?? "", plans.drainAgentNotes("main")].filter(n => n !== "").join("\n\n");
  loop.stepNotes = () => plans.drainAgentNotes("main");
  // Spec 092: who started a background process is told when it ends by itself.
  builds.onProcessExit = p => plans.addAgentNote(p.agent, `[Background process ${p.id} (${p.summary}) ${p.process.endedFor === null ? "ended by itself" : `was ended, as ${p.process.endedFor},`} with exit code ${p.process.exitCode}; ` +
    `api.processOutput({id: "${p.id}"}) shows its output.]`);

  // ---- The saved state
  if (resume !== null) {
    const { state: { session, turn, conversation, compactedThrough, firstPrompt, profile, model, oldResults = null, updated }, fork } = resume,
      savedAt = Date.parse(updated);
    loop.restore({ conversation, turn, compactedThrough, firstPrompt, oldResults }, Number.isNaN(savedAt) ? null : savedAt);
    publish("session.resumed", { from: session, fork, turns: turn, messages: conversation.length, savedProfile: profile, savedModel: model });
  }
  if (toolUpdates.missing.length > 0 || toolUpdates.differ.length > 0 || toolUpdates.updated.length > 0) {
    const { missing, differ, updated } = toolUpdates;
    publish("tools.updates", { missing, differ, updated });
  }
  const forkedFrom = resume === null ? null : resume.fork ? resume.state.session : resume.state.forkedFrom;
  // Once its log is closed the session may be another program's.
  loop.stateSink = async now => log.closed ? undefined : save({ ...now, session: id, workspace, profile: s.profile, model: loop.provider.model, forkedFrom,
    updated: instant(clock.millis()) },
    home, workspace);
  // A fork has a state of its own from the start, so that it can be resumed before its first turn ends.
  if (resume?.fork) await loop.saveState();

  // ---- Plugins, and what the agents and the user change
  const pluginRunner = o.pluginRunner === undefined ? plugins() : o.pluginRunner;
  if (s.pluginsOff === null && pluginRunner) {
    s.plugins = await opening.during(pluginRunner(s), late => late.close());
    opening.keep(() => s.plugins?.close());
  }
  // The proxy's questions for a plugin's or a subagent's connection go where that one's other questions go.
  proxy.askAs(async (caller, op, settled) => {
    const holder = [s.plugins, s.subagents].find(h => h?.owns(caller)), real = prompter ?? noPrompter;
    if (holder) return holder.networkQuestion(caller, op, real, settled);
    // What a plugin left behind when it was removed; its question isn't main's.
    return caller.startsWith(pluginAgent("")) ? { answer: "deny" } : real(op);
  });
  s.mounts = new MountStore(at, files, bus, origin, note => plans.addNote(note));
  const toolsOf = (who: string): ReadonlySet<string> | null => who === "main" ? agent?.tools ?? null : s.subagents?.tools(who) ?? null;
  const holds = interactive && settings.agent.backgroundQuestions === "wait", unasked = (who: string): string | null => permissions?.modeFor(who) === "plan" ? "plan mode is read-only"
    : prompter === null ? NOBODY_ALWAYS : Unattended.active() && !holds ? BACKGROUND_ALWAYS : null;
  Object.assign(plans.stores, {
    commands: new CommandStore(definitions, () => s.commands(), async () => s.forgetCommands(), bus, origin),
    // Spec 080: the session's custom agent for main, a subagent's own for a subagent.
    agents: new AgentStore(definitions, m => models.profiles.all.has(m), toolsOf, bus, origin, () => s.tools.tools.keys()),
    mounts: s.mounts, functions: new FunctionStore(definitions, functions, s.checkFunction, bus, origin),
    skills, skillStore: new SkillStore(definitions, bus, origin),
    plugins: new PluginStore({ at: definitions, disabled: settings.plugins.disabled, plugins: () => s.plugins, off: s.pluginsOff, probe: p => probe(p, s), unasked, tools: () => s.tools.tools.keys(), toolsOf,
      bus, origin }),
  } satisfies PlanState["stores"]);
  return s;
}
