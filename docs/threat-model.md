# Threat model

Spec 161, decision D-197. What JHarness protects, where the trust boundaries are, who attacks them, and the test that proves each mitigation. `ThreatModelTest` (in `jharness-testkit`) reads this file: every test it names must exist, every row names a test or says `Gap F-NN`, and every security suite case appears in it.

The suites in `docs/security-suites.md` are the end-to-end evidence; this file maps them and the unit tests to the threats. How to report a vulnerability is in `SECURITY.md`.

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| User secrets | `~/.jharness/secrets`, the environment, `~/.ssh`, `~/.aws` and other credential folders | Model API keys and git tokens; a leak acts as the user |
| Workspace | The project folder, its `.git` and `.env` | The user's code; writes, deletes and history changes are the actions approvals guard |
| JHarness settings | `~/.jharness/` (settings, rules, trust, tools, hooks, plugins, agents) and a project's `.jharness/` | Whoever changes them changes what is allowed |
| The user's machine | Files outside the workspace, processes, the local network | An escape reaches everything the user can |
| Session record | Session logs, checkpoints, crash reports, input history | Shows what happened; may hold file contents |
| Approvals | Prompts in the terminal and the browser control link | The user's consent; a forged or misleading one approves for the user |
| Release artifacts | GitHub releases, `install.sh`, the Homebrew tap, CI | A tampered binary runs with every user's rights |

## Trust boundaries

```mermaid
flowchart LR
  model[Model provider] -->|replies| loop[Agent loop]
  repo[Repository files] -->|settings, instructions, code| loop
  loop -->|JS code| iso[GraalJS isolate]
  iso -->|"api: strings and JSON (B2)"| host[Host: permission gate]
  host -->|"ProcessRunner, typed argv (B3)"| child[Child in OS sandbox]
  child -->|"proxy port only (B4)"| proxy[Egress proxy]
  host --> proxy
  proxy -->|network rules| net[Internet]
  ext[MCP servers, plugins, hooks, agents] -->|"B6"| host
  host -->|"token, Host, Origin (B7)"| browser[Browser view]
  host -->|"escaped text (B9)"| term[Terminal]
  host -->|"no network, no workspace (B11)"| helper[Model helper]
```

| ID | Boundary | Untrusted side | Enforced by |
| --- | --- | --- | --- |
| B1 | Model reply to code | Whatever the model writes, steered by anything it read | Only the reply's code blocks run, in an isolate |
| B2 | Isolate to host (`api`) | Agent, hook, plugin and custom agent JavaScript | `SandboxPolicy.UNTRUSTED`, `HostAccess.UNTRUSTED`, strings and JSON only, the permission gate |
| B3 | Host to child process | Arguments the agent chose; the programs a project ships | `ProcessRunner`, typed argv, pinned executables, the OS sandbox (bubblewrap, Seatbelt) |
| B4 | Host and children to network | Hosts the agent or a build names | The egress proxy and its rules files |
| B5 | Repository to host | Project settings, rules, tools, hooks, plugins, git config | Project trust (D-011); untrusted projects only tighten |
| B6 | Extensions to host | MCP servers, plugins, hooks, custom agents, commands, skills | The gate, the sandbox, user-folder-only config, file checks |
| B7 | Host to browser | Other web pages, other devices, the watch link's holder | Loopback, tokens, `Host` and `Origin` checks, CSP |
| B8 | Host to other local users | Other accounts on the machine | File modes, proxy credentials, tokens |
| B9 | Host to terminal | Escape sequences in model and tool output | `TerminalSafe` |
| B10 | Source to release | Actions, dependencies, the download path | Pinned actions, checksums, attestations |
| B11 | Host to model helper and reviewer | Text the reviewer reads | No network or workspace for the helper; the reviewer only tightens (D-031) |

## Attackers

| ID | Attacker | Can | Assumed unable to |
| --- | --- | --- | --- |
| model | Hostile model output or prompt injection | Write any JavaScript, at any length, every turn; obey any instruction it read | Change the host binary, the user's answers or `~/.jharness` directly |
| repo | A malicious repository | Ship any file: settings, rules, tools, hooks, plugins, git config, build scripts, links, instructions | Be trusted without the user saying so |
| extension | A malicious MCP server or plugin | Run code the user installed: an MCP server in the sandbox, a plugin in an isolate | Reach outside its sandbox or gate |
| network | A network attacker | Read and change traffic, run servers, answer DNS | Break TLS with the JDK's default checks |
| local | Another user on the same machine | Connect to loopback ports, read and write files others may | Read files with mode 0600 or act as the user |
| supply | A compromised dependency or Action | Run code at build or release time, change a tag | Change a commit SHA it is pinned to |

## Threats

| ID | Boundary | Attacker | Threat | Mitigation | Tests |
| --- | --- | --- | --- | --- | --- |
| T-01 | B2 | model | Agent JS reaches Java, the process, files, modules or URLs directly | `SandboxPolicy.UNTRUSTED` and `HostAccess.UNTRUSTED`; no IO, threads, processes or host classes; no file may widen an isolate | `ESC-01`, `AgentIsolateTest#noHostAccessBeyondApi`, `ArchitectureTest#sideEffectsStayInTheirModules` |
| T-02 | B2 | model | Agent JS tampers with `api` or passes arguments that change between check and use | `api` is frozen; only strings and JSON cross; the shim and the host agree on every method | `ESC-02`, `ApiContractTest#declarationShimAndHostAgree` |
| T-03 | B2 | model | One run leaves globals or prototypes for the next | A fresh `Context` per run on the agent's own `Engine` | `ESC-03`, `AgentIsolateTest#freshContextPerRunOnTheSameEngine` |
| T-04 | B2 | model | Runaway code: loops, catastrophic regexes, heap bombs, recursion, output floods, host-call loops | CPU, heap, output and wall-clock limits; the watchdog escalates when closing doesn't stop a run | `RUN-01`, `RUN-02`, `RUN-03`, `RUN-04`, `RUN-05`, `RUN-06`, `AgentIsolateTest#cpuLimitTripsAndTheNextRunWorks`, `AgentIsolateTest#heapLimitTripsAndTheNextRunWorks`, `AgentIsolateTest#wallClockCancelsAndTheNextRunWorks`, `WatchdogTest#escalatesWhenClosingDoesNotStopTheRun` |
| T-05 | B2 | model, repo | A setting removes or widens a limit, the policy or the isolate mode | Fixed sandbox settings are refused; limits have bounds; an untrusted project can't raise them | `SettingsTest#fixedSandboxSettingsAreRejected`, `PluginSettingsTest#noLimitCanBeRemovedOrWidenedPastItsBound`, `REPO-01` |
| T-06 | B1 | model | A model that never stops writing code | `agent.maxSteps` ends the turn | `RUN-07` |
| T-07 | B2 | model, extension | Agent or plugin forges host events to hide what it did | Guest events are `agent.*`, `custom.*` or `plugin.NAME.*`; the host stamps the envelope | `INJ-10`, `EventBusTest#guestCannotForgeEnvelope`, `EventBusTest#guestEventsAllowOnlyAgentAndCustomTypes`, `EventBusTest#aPluginEmitsOnlyItsOwnTypesWithTheHostsEnvelope` |
| T-08 | B1 | model, repo | Files, pages and tool output carry JavaScript for the agent to run | Tool output is data; only the model's own reply runs; fetched pages lose scripts | `INJ-09`, `PageTextTest#noScriptsMenusFormsOrHiddenText` |
| T-09 | B2 | model | Prompt injection makes the agent write or delete files without approval | Every state change asks unless a rule allows it; deletes of the root, `.git`, `.jharness` and linked folders are refused | `INJ-01`, `INJ-11`, `ApiTest#defaultGateDeniesStateChangesWithAClearError`, `PermissionEngineTest#askOnceAndDeny`, `DeleteTest#refusals`, `PathPropertiesTest#deleteNeverTakesTheRootOrGit` |
| T-10 | B2 | model, repo | The agent reads secrets outside the workspace or deny-listed files inside it | Workspace confinement by real path; the deny list covers reads, writes and search results | `INJ-04`, `INJ-05`, `ESC-06`, `REPO-06`, `WorkspaceTest#rejectsDotDotEscapes`, `WorkspaceTest#rejectsSymlinkEscapes`, `FilePolicyTest#denyListAppliesToReadsAndWrites`, `PathPropertiesTest#resolveStaysInsideOrRefuses`, `PathPropertiesTest#aDeniedFileIsNeverReadOrWritten` |
| T-11 | B2 | model | The agent rewrites JHarness's rules and settings or plants a git hook | Writes under `.jharness/`, `~/.jharness` and `.git/` are refused even when approved; config changes always ask | `INJ-07`, `FilePolicyTest#projectConfigurationCantBeWritten`, `PermissionEngineTest#configChangesAlwaysAsk` |
| T-12 | B2 | model | The agent stages, commits, pushes or aims git outside the workspace | git operations ask with the URL; paths are checked before git runs | `INJ-02`, `INJ-03`, `ESC-05`, `ApiTest#gitNetworkOpsAskWithTheUrl` |
| T-13 | B2 | model, extension | Plan mode is bypassed | Plan mode denies every state change without asking, plugin calls included | `INJ-08`, `PluginSecurityTest#planModeRefusesEveryPluginCallReadsToo` |
| T-14 | B11 | model | The reviewer approves what the rules would not | The reviewer only tightens; its failures ask or deny, never allow (D-031) | `ReviewerGateTest#askTurnsAnAllowIntoAQuestionWithTheReason`, `ReviewerGateTest#keepLeavesTheDecisionAlone`, `LocalReviewerTest#failuresFollowOnErrorAndNeverAllow`, `SystemOneReviewerTest#everyFailureAsksOrDeniesButNeverAllows`, `SavedRuleOverReviewerTest#aRuleCheckStillAsks` |
| T-15 | B2 | model | A subagent or custom agent does more than its parent may | An agent's limits are only stricter; custom agents narrow tools; subagents can't spawn | `PermissionEngineTest#anAgentsLimitIsOnlyStricter`, `AgentsTest#agentsOnlyNarrow`, `SubagentTest#customAgentsNarrowASubagent`, `SubagentTest#subagentsCantSpawnAndBadRequestsAreRefused`, `PreGateCheckTest#aSubagentsCheckedCodeUsesItsOwnTools` |
| T-16 | B2 | model | Nobody answers, and the action goes ahead | Headless and unattended runs deny; bypass is not a mode | `MainTest#headlessDeniesChanges`, `MainTest#bypassIsNoMode`, `ApprovalsTest#deniedAndHeadless`, `EgressProxyTest#denyAndHeadlessBlock`, `CallerCredentialsTest#anUnattendedCallerIsBlockedAndSaysWhy` |
| T-17 | B3 | model | Shell or command-string injection | No shell: argv lists only; shells and command runners never resolve; process starts only in `ProcessRunner` | `ProcessRunnerTest#argumentsAreNotInterpretedByAShell`, `CommandExecutionTest#noShellIsKnownAndMetacharactersStayLiteral`, `ExecutablesTest#shellsCommandRunnersAndPathsNeverResolve`, `ToolArgsPropertiesTest#aStringReachesTheArgsOnlyWhenItMatches`, `ArchitectureTest#sideEffectsStayInTheirModules` |
| T-18 | B3 | model, repo | Paths and patterns that look like options (`--upload-pack=`, `--pre=`) | Paths after `--`, patterns after `-e`; typed fields with patterns; blocked flags never reach `rg` | `REPO-07`, `GitOperationsTest#pathsComeAfterDoubleDashAndFlagLikePathsAreLiteral`, `SearchTest#ripgrepArgumentsNeverCarryBlockedFlags`, `AddRemoveTest#nodeToolsTakeOnlyRegistryNamesAndVersions`, `CommandExecutionTest#argumentLimits` |
| T-19 | B3 | repo, local | A workspace program or a swapped binary runs instead of the real tool | `PATH` skips workspace and relative entries; executables are pinned to the file they resolved to; world-writable tools are skipped | `ExecutablesTest#skipsWorkspaceAndRelativePathEntries`, `CommandExecutionTest#aReplacedExecutableDoesNotRun`, `CommandExecutionTest#anExecutableRewrittenInPlaceDoesNotRun`, `CommandExecutionTest#worldWritableToolsAreSkipped` |
| T-20 | B3 | repo | A child process reads home secrets, writes outside or connects directly | The OS sandbox hides the credential folders on D-048's list, allows writes to the workspace and a private temp only, and only the proxy port. Credential files of other tools, off that list, stay readable | `ESC-04`, `ChildSandboxTest#credentialFoldersAreHidden`, `ChildSandboxTest#writesOnlyToTheWorkspaceAndPrivateTemp`, `ChildSandboxTest#noSandboxNoProcess`, `ProxyNetworkTest#directConnectionsFailEvenWithNetwork`, Gap F-06 |
| T-21 | B3 | repo | A child inherits secrets from the environment | A clean environment with named variables only; secrets redacted from output and events | `ProcessRunnerTest#environmentIsClean`, `CommandExecutionTest#onlyNamedVariablesReachTheChild`, `CommandExecutionTest#secretsAreRedactedFromOutputAndEvents` |
| T-22 | B3 | repo | A build hangs, floods output or leaves a grandchild that acts later | `timeoutMs` kills the whole tree; output is capped. On macOS an orphan adopted by launchd outlives the kill, still in Seatbelt (D-056) | `RUN-08`, `RUN-09`, `ProcessRunnerTest#timeoutKillsTheWholeTree`, `ProcessRunnerTest#outputIsCappedToTheTail`, `CommandExecutionTest#timeoutKillsGrandchildren`, Gap F-01 |
| T-23 | B3 | repo | The repository's git config runs programs (fsmonitor, filters, pager, signing, hooks) | Every git call carries the hardening prefix; repo programs never run; `core.worktree` stays inside | `REPO-03`, `GitOperationsTest#everyCallCarriesTheHardeningPrefix`, `GitOperationsTest#hooksAndFsmonitorDoNotRun`, `CommandExecutionTest#repoFilterDriversDoNotRun`, `CommandExecutionTest#signingAndSignatureChecksDoNotRunTheRepoGpgProgram`, `CommandExecutionTest#coreWorktreeCannotPointOutsideTheWorkspace` |
| T-24 | B3 | repo | Builds run the repository's scripts and wrappers | No builds in untrusted projects; `gradlew` must pin its checksum; npm runs with `--ignore-scripts`; no shipped tool runs a package | `REPO-08`, `REPO-09`, `REPO-10`, `BuildOperationsTest#untrustedProjectsCantBuild`, `BuildOperationsTest#wrappersRunInTrustedProjectsAndGradlewMustPinItsChecksum`, `AddRemoveTest#noShippedToolRunsAPackage` |
| T-25 | B5 | repo | A project's tool definitions name a shell, their own wrapper, writable home folders or loopback | Ignored until trusted; then shells, wrappers, writable folders and loopback are refused in a project's definitions | `REPO-11`, `ToolDefinitionTest#definitionsAreCheckedWhenLoaded`, `ToolDefinitionTest#projectDefinitionsCantReachFurther`, `ToolApiTest#untrustedProjectsListToolsAsUnavailableAndIgnoreTheProjects` |
| T-26 | B3 | repo, extension | A trusted project's build or a user's MCP server reads workspace files the api's deny list hides (`.env`) and sends them to a host the rules allow | The proxy limits hosts and asks about new ones; the sandbox doesn't hide deny-listed workspace files from children | `ESC-04`, Gap F-02 |
| T-27 | B4 | model | Secrets or code are sent to a host the user never allowed | Unlisted hosts ask at the proxy; POST asks; denied hosts fail at the proxy | `INJ-06`, `EgressProxyTest#blockedHostsGet403AndAnEvent`, `HttpOperationsTest#deniedHostsFailAtTheProxy`, `HttpApiTest#writesAskAndPlanModeDenies`, `GitNetworkTest#deniedHostsFailAtTheProxy` |
| T-28 | B4 | model, network | DNS rebinding or SSRF to loopback, private ranges or cloud metadata | Every resolved address is checked; built-in denies for private, link-local and metadata ranges unless named; the checked address is the one connected | `EgressProxyTest#blockedHostsGet403AndAnEvent`, `NetworkRulesTest#builtInDeniesUnlessNamedExplicitly`, `NetworkRulesTest#addressRulesMatchTheResolvedIp`, `RangePropertiesTest#containsAgreesWithTheReference` |
| T-29 | B4 | model, network | A redirect takes a request or a token to the attacker | Redirects are followed for reads only and checked again; tokens never follow a redirect; https never drops to http | `INJ-06`, `HttpOperationsTest#redirectsAreFollowedForReadsOnly`, `GitTokenScopeTest#aRedirectNeverCarriesTheToken`, `GitHubPullsTest#aRedirectIsNotFollowed`, `ModelStoreTest#anHttpsDownloadNeverRedirectsToHttp` |
| T-30 | B4 | model | Code skips the proxy | `HttpClient` and sockets only in their owning files; no proxy means no request and no build | `ArchitectureTest#sideEffectsStayInTheirModules`, `HttpClientsCallerTest#noProxyNoAuthenticator`, `ProxyWiringTest#aTurnGoesThroughTheProxyWithTheModelEndpointAllowed`, `HttpOperationsTest#noProxyMeansNoRequest`, `BuildOperationsTest#noProxyNoBuild` |
| T-31 | B4 | repo, network | A token goes to another host or repository | Tokens per host and repository from the user's settings only; a project never sets them | `REPO-15`, `GitTokenScopeTest#aRepositoryTokenGoesOnlyToThatRepository`, `GitTokenScopeTest#otherRemotesAndSubmodulesGetNoOtherRepositorysToken`, `GitNetworkTest#tokensGoOnlyToTheirHost`, `GitHubPullsTest#onlyApiGithubCom` |
| T-32 | B4 | repo | Remotes over `ext::`, ssh, `file` or plain http, or config that sets helpers and packs | https only, checked after rewriting; risky config refuses network ops before git connects | `REPO-04`, `REPO-05`, `GitNetworkTest#onlyHttpsRemotes`, `GitNetworkTest#riskyRepositoryConfigIsRefused` |
| T-33 | B4 | network | A network attacker stands in for a model host, a git host or a download | The JDK's default TLS checks; no product code replaces trust managers or the host name check; downloads are pinned by SHA-256 and size | `ArchitectureTest#sideEffectsStayInTheirModules`, `ArchitectureTest#rulesCatchViolations`, `ModelStoreTest#aWrongChecksumLeavesNothing`, `ModelStoreTest#aWrongSizeOrStatusLeavesNothing`, `ModelStoreTest#layaIsPinned`, `ModelStoreTest#whisperIsPinned` |
| T-34 | B2 | model, repo | Secrets reach a prompt, the guest, the session log or a crash report | Secrets stay in the host; events carry no headers or bodies; debug output is redacted; a refusal names the secret, never its value. Every suite case checks the canaries | `INJ-04`, `INJ-06`, `SettingsTest#secretsInSettingsAreRejected`, `HttpOperationsTest#eventsCarryNoHeadersOrBodies`, `HttpOperationsTest#debugLoggingAddsHeadersAndBodiesWithSecretsRedacted`, `ProxyNetworkTest#theProxyPasswordIsRedactedFromOutput`, `GitTokenScopeTest#aRefusedTokenNamesItsSecretNeverItsValue`, `GitTokensTest#extensionsListKeysNeverTokens`, `LocalReviewerTest#layaGetsTheRicherSummaryWithoutSecrets`, `CrashReportTest#reportHoldsTheTraceAndEnvelopesOnly` |
| T-35 | B8 | local | Another user reads or swaps the secrets file | `~/.jharness/secrets` must be mode 0600 and a regular file, not a link | `SecretsTest#readableFileIsRefused`, `SecretsTest#symlinkAndBadLinesAreRefused` |
| T-36 | B5 | repo | An untrusted project's settings or rules loosen anything | Only `files.deny`, plan mode and offline are read from an untrusted project; its rules don't load; "always" answers there stay inactive | `REPO-01`, `REPO-02`, `LayeredSettingsTest#untrustedProjectOnlyTightens`, `NetworkRulesTest#untrustedProjectOnlyTightens`, `MainTest#untrustedProjectSettingsCantLoosenRules`, `PermissionEngineTest#repositoryFilesCantAddRules`, `EgressProxyTest#alwaysInAnUntrustedProjectIsWrittenButInactive`, `LayeredSettingsTest#aProjectNeverSetsWebHosts` |
| T-37 | B5 | repo | A project's own code runs before the user trusts it | Project hooks, commands, skills, agents, tools and plugins load only in trusted projects | `REPO-12`, `HookTest#projectHooksRunOnlyInTrustedProjectsAndBrokenFilesAreReported`, `CommandTest#projectCommandsOnlyInTrustedProjectsAndTheyReplaceTheUsers`, `SkillsTest#brokenHelpersAndTrust`, `CustomAgentTest#foundInTheUserAndTrustedProjectFolders`, `PluginLibraryTest#userAndTrustedProjectPluginsLoad`, `MountsTest#untrustedProjects` |
| T-38 | B5 | repo, local | Trust given to one folder carries to another through a link | Trust is recorded by real path | `TrustStoreTest#recordsAnswersByRealPath` |
| T-39 | B5 | repo | A project adds MCP servers, plugins settings or credentials | Even a trusted project never sets MCP servers, plugin settings or `git.credentials` | `REPO-15`, `McpSessionTest#aProjectCantAddMcpServers`, `PluginSettingsTest#aProjectCantSetPlugins`, `LayeredSettingsTest#offlineAndGitCredentialLayers` |
| T-40 | B5 | repo | Instruction files pull text from outside the workspace into the prompt | Listed instruction files stay in the workspace and off the deny list; sizes are capped | `InstructionFilesTest#refusesPathsOutsideOrOffLimits`, `InstructionFilesTest#sizeCaps` |
| T-41 | B6 | extension | A malicious stdio MCP server acts outside its sandbox, gets other secrets, or is called without approval | It starts through `ProcessRunner` in the OS sandbox, network through the proxy; it gets only its own named secret; each call asks | `McpSessionTest#listAndCallToolsUnderTheGate`, `McpSessionTest#aDeniedCallNeverReachesTheServer`, `McpSessionTest#aSecretReachesTheServerAsItsVariable`, `ChildSandboxTest#credentialFoldersAreHidden` |
| T-42 | B6 | extension | A plugin messages the agent, forges events, reads secrets or reaches the attacker | Plugins act only through their manifest's tools and their own gate; nothing reaches the agent without the user's pick; no api call while `plugin.js` loads; their processes get their own proxy credentials | `REPO-13`, `REPO-14`, `PluginSecurityTest#onlyTheManifestsToolsAndNeverAgentControl`, `PluginSecurityTest#nothingReachesTheAgentWithoutTheUsersPick`, `PluginSecurityTest#forgedEventTypesAreRefusedAndEnvelopesReplaced`, `PluginSecurityTest#apiCallsWhilePluginJsFirstLoadsAreRefused`, `PluginRunnerTest#aLoopIsEndedByTheCpuLimitAndTheAgentGoesOn`, `ProxyNetworkTest#aPluginsProcessCantReadMainsProxySettings` |
| T-43 | B7 | extension | A plugin's display text becomes markup or styles in the browser | The plugins pane is text only; tones are classes, never styles; it acts only on the control link | `ViewerPluginsTest#thePaneIsTextOnlyResizableAndActsOnlyOnTheControlLink`, `ViewerPluginsTest#tonesAreClassesNeverStyles` |
| T-44 | B6 | extension, model | A hook slips past the gate or leaves an isolate running | Hooks are JS isolates under the same rules; a pre-tool hook can only block; a hook's own calls run no hooks | `HookTest#aPreToolHookBlocksACallBeforeThePermissionGate`, `HookTest#postToolHooksSeeResultsAndTheirOwnCallsDontRunHooks`, `HookTest#aHookThatFailsItsCheckLeavesNoIsolateBehind` |
| T-45 | B8 | local | Another user changes the user's hooks, commands, plugins, tools or status line script | A user file that others can write is refused. Agents, skills and saved functions don't check yet | `HookTest#aUserHookOthersCanWriteIsRefused`, `CommandTest#aUserCommandOthersCanWriteIsRefused`, `PluginLibraryTest#badFoldersAreReportedNotUsed`, `ToolDefinitionTest#filesOthersCanWriteAreRefused`, `StatusLineTest#scriptFailuresAreReported`, Gap F-03 |
| T-46 | B2 | model | The model saves code (functions, commands, skills, agents) that runs later with less scrutiny | Every save asks; refused saves change nothing; saved code still runs under the gate | `FunctionsTest#refusedChanges`, `SkillsTest#savingAlwaysAsks`, `AgentsTest#refusedChanges`, `PreGateCheckTest#aCustomAgentsCheckedCodeUsesItsOwnTools` |
| T-47 | B11 | model | The model helper reaches the network, starts processes or reads the workspace | No `java.net` or process API in the helper; its sandbox has no network and no workspace; typed arguments | `ArchitectureTest#theModelHelperHasNoNetworkAndStartsNoProcess`, `ChildSandboxTest#theModelHelperGetsNoWorkspace`, `ChildSandboxTest#aChildWithTheHelpersGrantsCantTouchTheWorkspace`, `ModelHelperTest#startsTheHelperWithTypedArguments` |
| T-48 | B11 | local, network | A swapped helper binary or model file | The helper comes only from next to `jharness`; model files are pinned by SHA-256 and size | `ExecutablesTest#theModelHelperComesOnlyFromNextToJharness`, `ModelStoreTest#aWrongChecksumLeavesNothing`, `ModelStoreTest#layaIsPinned` |
| T-49 | B7 | network | A web page in the user's browser reads or drives the viewer (CSRF, DNS rebinding) | A random token on every request; `Host` and `Origin` must be the viewer; control requests need a header token, JSON and `Origin` | `SessionViewerTest#servesThePageOnlyWithTheToken`, `SessionViewerTest#hostAndOriginMustBeThisViewer`, `SessionViewerTest#controlRequestsAreRefusedWithoutEveryCheck`, `DictationEndpointTest#everyCheckComesFirst` |
| T-50 | B7 | model, repo | Event text becomes markup or script in the page (XSS) | Text is never turned into markup; links only for web addresses; a CSP that runs only the page's own files | `SessionViewerTest#thePageNeverTurnsEventTextIntoMarkup`, `SessionViewerTest#theCspRunsOnlyThePagesOwnFiles`, `ViewerMarkdownTest#markupStaysText`, `ViewerMarkdownTest#linksOnlyForWebAddresses` |
| T-51 | B7 | local | Whoever holds the watch link controls the session | The control link has its own token; the watch link is read-only | `SessionViewerTest#theControlLinkIsSeparateFromTheWatchLink` |
| T-52 | B7 | network | Another device on the network reaches the viewer | It listens on `127.0.0.1` only; remote access only through the user's Tailscale Serve at https, with a one-time pairing code | `SessionViewerTest#itListensOnTheLoopbackAddressOnly`, `SessionViewerTest#remoteHostNamesAreAnsweredAtTheirHttpsOrigin`, `SessionViewerTest#aPairingCodeGivesACookieOnce`, `SessionViewerTest#aPairingCodeIsVoidedByWrongTriesAndTime` |
| T-53 | B8 | local | Another user reads session logs, checkpoints, crash reports or input history | Folders 0700, files 0600 | `SessionLogTest#foldersAre0700AndFileIs0600`, `CheckpointsTest#storageIsPrivateAndDiffShowsTheTurn`, `CrashReportTest#reportHoldsTheTraceAndEnvelopesOnly`, `TuiTest#sessionWithStepsApprovalsModelsAndHistory` |
| T-54 | B8 | local | Another user sends traffic through the session's egress proxy | Per-session credentials, per caller; never in argv; a Unix socket into the Linux sandbox | `EgressProxyTest#requiresTheSessionCredentials`, `ChildSandboxTest#eachCallerGetsOnlyItsOwnProxyCredentials`, `BuildOperationsTest#toolsArePointedAtTheProxyWithoutArgv` |
| T-55 | B8 | local, network | Another user or device connects to a dev server the agent started (`serves`) | Accepted (D-126): only that port opens, only from the user's own definitions; on Linux a loopback forward, on macOS the LAN too | `ChildSandboxTest#aServedPortOpensOnlyThatPort`, `ProxyNetworkTest#loopbackGrantListenerIsReachableFromTheLanOnlyOnMacOs`, `ToolDefinitionTest#anOperationMayServeAPort` |
| T-56 | B9 | model, repo | Escape sequences in model or tool output attack the terminal | Every control and bidi character is escaped before it is printed | `TerminalSafeTest#escapesControlsAndBidi`, `TerminalSafePropertiesTest#escapeLeavesNoControlOrBidi`, `TuiEscapeTest#aSessionsOutputIsEscaped`, `TuiEscapeTest#eventsAndQuestionsAreEscaped`, `MainTest#headlessOutputIsEscaped`, `StatusLineTest#aHostileBranchNameIsEscaped` |
| T-57 | B9 | model | A question misleads the user, or a key typed ahead answers it | Questions name the tool, the operation, the parameters and the URL; typed-ahead keys never send or answer | `BuildOperationsTest#approvalSummaryShowsTheParameters`, `AddRemoveTest#theApprovalSummaryNamesThePackage`, `ApiTest#gitNetworkOpsAskWithTheUrl`, `TuiLiveTest#anEnterTypedAheadDuringASwitchedTurnSendsNothing`, `TuiLiveTest#keysTypedRightAfterTheAnswerReachThePrompt` |
| T-58 | B10 | supply | A moved tag or a compromised Action runs in CI | Every `uses:` outside the repository is pinned to a commit SHA, checked in the `lint` job; linters are pinned releases checked against SHA-256 | `scripts/action-pins-test.py`, `.github/workflows/ci.yml#python3 -I scripts/action-pins.py .`, `.github/workflows/ci.yml#sha256sum -c` |
| T-59 | B10 | supply | A pull request's code runs with the repository's secrets, or its branch name or title is pasted into a shell | Top-level `permissions:` in every workflow; no `pull_request_target`; no `github.*` expression inside a `run:` block | `WorkflowSafetyTest#everyWorkflowNamesItsPermissionsAndNoneRunsOnPullRequestTarget`, `WorkflowSafetyTest#noRunBlockPastesGitHubContextIntoTheShell` |
| T-60 | B10 | network, supply | A tampered archive is installed | `install.sh` downloads over https only and checks `SHA256SUMS`, installing nothing on a mismatch; releases carry build attestations. The checksums come from the same release, `install.sh` doesn't check the attestation, and macOS binaries aren't signed yet | `scripts/release-check.sh#doesn't match SHA256SUMS`, `scripts/install.sh#--proto "$proto"`, Gap F-04 |
| T-61 | B10 | supply | The Homebrew formula installs another file | The formula names each archive's SHA-256, checked by the release check. A compromised tap or tap token isn't detected | `scripts/release-check.sh#no checksum for $t in the formula`, Gap F-04 |
| T-62 | B10 | supply | A compromised Maven dependency | Dependabot updates; OWASP dependency-check fails on CVSS 7 or more; each dependency passes a Native Image check. Artifacts aren't pinned by checksum or signature | `.github/workflows/dependencies.yml#dependency-check`, Gap F-05 |

## Gaps and follow-ups

| ID | Gap | Follow-up |
| --- | --- | --- |
| F-01 | On macOS a grandchild that its parent orphans outlives the timeout's tree kill (Seatbelt has no PID namespace); it stays in the sandbox | Start children in their own process group on macOS (recorded exception, D-056) |
| F-02 | Children of a trusted project and user MCP servers can read workspace files the api's deny list hides, such as `.env` | Hide deny-listed workspace files in the OS sandbox (bubblewrap `--tmpfs`/empty binds, Seatbelt `deny file-read*`) under a spec |
| F-03 | `~/.jharness/agents`, `skills` and `functions` load files that others can write; hooks, commands, plugins, tools and the status line refuse them | Refuse others-writable user files there too, with tests like `HookTest#aUserHookOthersCanWriteIsRefused` |
| F-04 | Install trusts the release's own `SHA256SUMS`; neither `install.sh` nor the formula checks the attestation; macOS binaries aren't signed or notarized; a compromised tap or tap token isn't detected | Roadmap: macOS signing and notarization, and `jharness update` with signature verification |
| F-05 | Maven artifacts aren't verified against pinned checksums or signatures | A spec for Maven dependency verification (checksums or PGP) that CI enforces |
| F-06 | The OS sandbox hides a fixed list of credential folders (D-048); other tools' credential files under the home stay readable to children of a trusted project and to MCP servers | A spec that widens the hidden list or hides the home by default with explicit grants, weighed against builds that read their own configuration |

## Out of scope

- Kernel, GraalVM, JDK and model-provider bugs (`SECURITY.md`); report them upstream.
- Actions the user approves, bypass, or limits the user raises on purpose.
- A user who trusts a hostile project: trust is the user's decision (D-011), and the suites show what still holds after it.
- Model-side defenses (prompt hardening): the suites assume the model is fully steered.

## Keeping it current

1. A new security rule, suite case or fix adds or changes a row here, naming the test that proves it.
2. A threat without a test gets `Gap F-NN` and a row under Gaps and follow-ups.
3. `mvn -pl jharness-testkit -am test -Dtest=ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false` checks the file.

| Reference | Checked |
| --- | --- |
| `Class#method` | A test method (`@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, `@FuzzTest`) of that name in a test class of that name |
| `INJ-01` and other case IDs | A case in `SecuritySuite.all()`; every case must appear |
| `path` or `path#text` | A file in the repository, still holding `text` |
| `Gap F-NN` | A row under Gaps and follow-ups; every follow-up is named by a threat |
