# Plan 082 — Mounts without a restart

Spec: `spec.md`

## Approach

- **Live mounts.** `FilePolicy.mounts` becomes a volatile list, replaced whole by `addMount` and `removeMount` (synchronized). Everything that reads mounts (`read`, `readContext`) goes through the policy, so a change shows in the next call.
- **Links.** `FilePolicy.read` retries a path that matches no mount with its longest existing part made real (`realForm`), so `/var/…` finds a mount kept as `/private/var/…` on macOS; the mount's own checks apply. Writes are unchanged and still refused in mounts.
- **Store.** `MountStore` (`jharness-agent`):
  - `check(path)` expands `~/`, needs an absolute folder, takes the real path, and refuses `/`, the home folder or a folder holding it, the workspace and folders in it, and `~/.jharness`.
  - `add(real, scope, by)` and `remove(path, by)` change the policy, then the settings file: read the JSON, edit `files.mounts`, write it pretty through a temporary file and an atomic move. A link or invalid JSON is refused.
  - Each change publishes `files.mount_changed` and queues a note.
  - `list()` says where each mount is saved.
- **Notes.** `PlanState.addNote` queues text that `note()` adds to the main agent's next message, once.
- **TUI.**
  - `/mount` shows a table; `/mount PATH [--user|--session]` adds one, and in an untrusted project it says the mount lasts this session.
  - `/unmount PATH` removes one, and Tab offers the current mounts.
  - The help lists both.
- **Model.**
  - `HostApi.requestMount` sends a `CONFIG` operation after `Planning.mountRequest`. That check takes the fields `path` and `reason` (1 to 500 characters), runs `MountStore.check`, and refuses a folder that is already mounted.
  - `applyMount` adds the mount with the default scope.
  - The shim, `api.d.ts`, metadata, `AgentDefinition.API` and the contract counts gain the method.
  - `FilePolicy.read` adds the hint to "outside the workspace" errors for absolute paths.
- **Docs.** User guide, `docs/api.md`, D-115, Q126, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The host writes settings, only for the user's command or yes | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | `requestMount` takes and returns strings | Yes |
| VII Safe by default | Read-only; the model only asks, every time; untrusted projects can't save mounts; `/`, home and `~/.jharness` refused; the deny list applies | Yes |
| VIII Events | New `files.mount_changed` | Yes |
| IX Native first | No dependency; one host method in the metadata | Yes |
| X Tested | `MountsTest`, `TuiTest.mountAndUnmount`, contract tests; the security suite's untrusted-mount case still passes | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A mount exposes secrets | The deny list applies inside mounts; home, `/` and `~/.jharness` are refused |
| The model talks the user into a mount | Every request asks with the path and the model's reason; the user decides |
| Rewriting settings.json loses formatting | Only JSON values are kept, as other commands that save settings do; written atomically |
