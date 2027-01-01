# Plan 267 — /extensions reload reads the models too

Spec: `spec.md` · Status: Done · Created: 2027-01-01

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, III, VI | No process, no agent code, nothing new between host and engine | Yes |
| II | Only what the user types starts a reload; no `api` call does | Yes |
| IV | Starts nothing | Yes |
| V | Model requests go through the proxy as before. Its automatic rules follow the profiles in both directions | Yes |
| VII | Trust is the start's, read by the same function. A project gets less than at a start: no new address. Keys reach neither events nor messages | Yes |
| VIII | `extensions.reloaded` says what changed; `session.model_changed` when the profile in use did | Yes |
| IX | No package | Yes |
| X | Each security row below has a test | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The profiles and keys in use, what the main agent runs on, reading them again, the check of a project's addresses | New, `src/agent/sessionmodels.ts` |
| What differs between two sets of profiles, and the lines about it | New, `src/agent/modelchange.ts` |
| The merged settings before the command line's, and the user's own profiles, beside the result | `src/config/settings.ts`: `Layered` |
| How a session reads its settings again | `src/cli/program.ts` gives `openSession` a function with its own trust and flags |
| The step itself, in one piece with `/model` | `src/agent/session.ts`: `reloadModels`, under the lock of `switchModel`, and the part of `switchModel` that both use |
| Automatic rules that follow what is in use | `src/agent/sessionnetwork.ts` |
| Who uses which provider now | `src/agent/agentloop.ts` (`calling`), `src/llm/httpprovider.ts` (`closed`) |
| The lines, `/model`'s list, the browser's menu, help | `src/cli/eventprinter.ts`, `commands.ts`, `browsercontrol.ts`, `helptext.ts` |

A provider keeps the `Secrets` it was made with. Today it asks the session for the key at each request; with keys that change, an old subagent would send a new key to an old address.

## What could go wrong

| Case | Answer |
| --- | --- |
| A file that came with a branch gives the project a profile with an address of its own and the name of the user's key | The pair of address and key name must be in the user's own settings, or known from the start with the key's value unchanged; else nothing changes. At a start it counts, as today (D-043) |
| The same without a key: the conversation would go to the new address | The same answer, as the pair is new |
| The project wasn't trusted, or `.jharness` became a link | `layered` decides, with the trust of the start; its link check is made at each read |
| A new key goes to an old address, or an old key to a new one | Each provider has one entry: a profile and the secrets that were read with it |
| The old address stays open, or closes under a request | At each decision the proxy picks the lines of the profiles and of the providers in use: the main agent's, the one whose request is under way, those of open subagents |
| A reload reads `network.rules` again by the way | It doesn't: only the automatic part changes |
| The body log writes a new key | It hears all keys, old and new, before the profiles change |
| A message quotes a key that was pasted in the wrong place, or an address with a password | Known keys and the user part of an address are cut out before the event |
| A file is read half written, or changes between two reads | Each file is read once; a part is no JSON or misses a field, and then nothing changes |
| `/model` runs at the same time | Both take the same lock; the later one sees what the first left |
| The profile that `/model` queued is gone when the turn ends | `/model`'s own message, and the profile in use stays |
| A compaction is under way | Its request ends with the old provider, whose address stays open that long |
| The reviewer, plugins | The reviewer has an address and a key of its own, which only a start reads. Plugins send no model requests |
| `--max-cost` | Only with `-p`, where nothing can be reloaded. A request without a price ends such a run in any case |
| `--log-model-bodies` | The function that reads again turns it on for the new profiles too |
| `--model NAME` or a custom agent's model names a profile that is gone | The reload reads without it, so that the file alone decides |
| The price tier, compaction thresholds, cache marks | They come from the provider, which is replaced; `useProvider` resets what belongs to the old one |

## Found and tried

- The MCP servers are in the same file: their part of the reload said the same mistake a second time, and with what it quoted. It is cleaned too now, and said once.
- A host with a dot at its end can't be named by a network rule, so a profile with one is a mistake at a reload, before anything changes.
- A custom agent whose own model is gone got the main agent's old entry. It is refused now, as `spawnAgent` with that name is.
- 21 faults planted by hand. 20 were noticed at once; for the lock with `/model` a test was added.
- The review planted more, and nine passed: a reload that didn't keep the new secrets, a new subagent with the start's key, an untrusted project trusted at the second read, a subagent's outdated entry, new profiles' keys not learned, the session on the new profile before its server answered, the context notice dropped, `api.saveAgent` with the start's profiles, and the event without the models after a later failure. Each has a test now. Of about 100 faults planted after the second look two pass, and change nothing: a second read without `--offline`, as only the start's `offline` counts, and a message that isn't searched for known keys once more at its end.
- `test/agent/orders.test.ts` changes the profiles among prompts, Esc, `/model`, compactions and reloads; 40 orders each of its two games passed.

## After the review

| Found | Now |
| --- | --- |
| An address known from the start took a new key under the old name | It counts only while its key has the start's value |
| An address that no rule can name threw inside the proxy's decisions | The rules are made at the start and at each reload, which say what is wrong. A decision only picks from lists that are there |
| `contextWindow` set to the default's number counted as no change | It is one; a context window that a wrong key didn't get is asked for again |
| Cleaning a message took quadratic time | Each step is linear, and a long value is cut first: 4 MB in a second at most, measured |
| Every value in `secrets` was left out of the body log, also `user` | Only the keys that profiles name |
| A subagent on a gone profile read the top-level list's files in subfolders | It keeps the list of its own profile |
| Second look: a known key with a dot or slash was shortened piece by piece first, and its tail stayed | Known keys are taken out first |
| Second look: after a stale default the command line's profile was asked for at each reload, also when the file was right by then | The file alone is read first |
| Second look: hosts and names such as `mistral2501` were shortened too | Only what may be a key in a message about a mistake is |
| While testing the hint: behind a plain `http` address an unreachable server is the proxy's 502 | The hint shows there too |
