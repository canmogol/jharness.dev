# Spec 267 — /extensions reload reads the models too

Status: Done · Phase: Bun · Created: 2027-01-01

## Summary

Who adds a model to `~/.jharness/settings.json` while JHarness runs has to start it again before `/model` knows the name. From this spec on `/extensions reload` reads the model profiles and their keys too, and one line says what changed (D-320).

```
▸ models: mistral-large is new, mistral has another price
```

## Roadmap items

- `/extensions reload` also reads the model profiles and their keys, and says in one line what changed (user, 2027-01-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I add a model, or a new key for one, and use it in the session that runs | User, 2027-01-01 |
| — | I hear what a reload changed, and which of my edits need a new start | User, 2027-01-01 |

## Design

**What is read again.** The settings in the same way as at the start, with the same trust and the command line's `--offline` and `--log-model-bodies`; of them the `models` and the top-level `instructions` list count. The keys: the environment as it was, and `~/.jharness/secrets` anew, for model profiles only. A key in the environment wins over the file, as at the start: when the file's value changed and the environment has one, a line says that the environment's counts. Tokens of git, MCP servers and the reviewer stay as they were read at the start.

**When.** With the parts that wait already: once the main agent's turn and the steps that other agents run have ended. After the protected files, before the MCP servers.

**What becomes of each profile.**

| Case | What happens |
| --- | --- |
| New | `/model`, Tab, the browser's menu, `api.models()`, `spawnAgent` and custom agents know it |
| Changed, not in use | The next agent or `/model` that uses it gets the new one |
| Changed, and the main agent runs on it | From the main agent's next request on. A request under way ends with the old one, its retries too |
| Gone | Nobody can choose it any more |
| Gone, and the main agent runs on it | The session goes on with the old entry until `/model`, and the line says so |
| A subagent that is open | It keeps the entry and the key that it started with until it is closed |
| Another default `model` | Said, not switched to |

**The line** names each new and gone profile, and for a changed one what is different: `provider`, `address`, `model id`, `key name`, `key`, `price`, `context window`, or the setting's own name. A new address is shown without a user or a query. A key's value never shows.

**Other settings.** When the file has changes in other sections, a second line names these sections, without values, and says that they count from a new start.

**A mistake** in a settings file or in `secrets`: no model and no key changes, and the line has the start's own message. Of a value that it quotes it shows a plain short word at most, else the first four characters, as the value may be a key in the wrong place. Known keys are taken out before anything is shortened. The names of profiles that were read stay whole, and so does the host in the line about a changed address.

**An address that no network rule can name**, such as a host with a dot at its end or port 99999, in a profile or an MCP server: a start stops and names the setting, a reload changes nothing and says it.

**The network.** The addresses that are open by themselves (D-025) are those of the profiles as they are now, and of what an agent still uses. An old address closes as soon as the last one that uses it is done. The rules are made when the settings are read, never while a connection is decided.

**A project's settings** may set as much of `models` as at a start, but for one thing: a reload takes no address from them that is new. Each profile's address, together with the name of its key, has to be one that the user's own settings have now, or one that the session started with, as long as that key still has the value that it had at the start. A user who moves to another server with a new key under the old name doesn't want it at the old one. Otherwise nothing changes, and the line says that it takes a new start. Servers are compared as the network rules compare them (any case, the default port, without a user), and the scheme, the path, the query and a fragment count too, as some servers pass requests on to whoever the path names.

**The event.** `extensions.reloaded` gets a `models` field with the same facts.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After a reload a new profile works in `/model`, Tab, the browser's menu, `api.models()`, `spawnAgent` and a saved custom agent; a gone one is unknown to all of them |
| AC-02 | The profile in use changes with the next request: address, model id, key, price, context window, compaction threshold, instruction files. A request that is under way or waits for its retry ends with the old one |
| AC-03 | A gone profile that is in use goes on with its old entry, its instruction files and its key, also for a subagent that is started without a model, until `/model`. A new default is said and not switched to |
| AC-04 | A changed value in `secrets` is used from the next request on and said as "another key". An open subagent never sends the new key to the old address |
| AC-05 | With a mistake in the user's settings, a trusted project's or `secrets`, all stays as it was, and the line has the message without a key's value |
| AC-06 | The network's own rules are those of the new profiles and of what is still in use; the old address is closed once nothing uses it; offline only local ones are open |
| AC-07 | A reload never takes a new address, or a known one with another key's name or value, from a project's settings. An untrusted project's models never count, nor do those behind a link, also when the link came after the start |
| AC-08 | No event, log, body log or message has a key's value, old or new, also one of a reload that changed nothing; the body log knows them before the first request |
| AC-09 | One line says what changed, another which other sections need a new start; both in the terminal, and the event has the same. `jharness log` shows it |
| AC-10 | Two reloads at once, a reload during a turn, during `/model` and during a compaction end in one consistent state |
| AC-11 | `/help`, the user guide, `docs/extensions.md`, `assets/guide.md` and the threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| `/extensions` doesn't name changed models before the reload | The reload says it |
| An open subagent goes on with its old key. When the server refuses the key, the address or the model, and the profile has another by now, its error says to start a new one | One entry for each agent, from its start to its end, is simple to rely on |
| What a server said of its context window is kept for the same address and model | As with `/model` |
| A project's `logBodies`, which never counts, is dropped without a word at a reload | The start names it |
| `ui.theme` and `files.mounts` aren't named among the other sections | `/theme` and `/mount` write them and use them at once, so the line would mislead |
| A project's own profile holds up all model changes once its key's value changes, until a new start | The user's file doesn't name its address, so nothing says that the new key may go there |
| With `--model NAME` and a default that no profile has, a reload takes that default as the start did, until the file is right by itself; once NAME is gone too, it is a mistake | Two mistakes at once |
| A name of a profile that wasn't read yet, with letters and digits mixed, is shortened in a message about a mistake | It may be a key |
| A project that brings a new address holds up the user's own model changes until a new start | Nothing or all is easier to understand than a part |

## Out of scope

- Reloading any other setting, or the tokens of git, MCP servers and the reviewer.
- `-p`: it has no `/extensions reload`, so `--max-cost` always counts with the prices of the start.
