// Plain rule checks that run with the action reviewer, before the model (spec 077, D-110). A model reads names, not intent, so a
// write to a CI workflow, a deleted test, an unasked push or an MCP merge can score as fitting. Each check looks at the action's
// path, remote or tool name, which the host sets, and at the words of the request, which the user wrote. A match whose subject the
// request doesn't mention makes the decision ask; a check never allows or denies.
import type { Operation } from "../security/operation.ts";
import { asText, at, items } from "./jsonfields.ts";

/** A check that matched: its name and one line for the user. */
export interface Match { readonly check: string; readonly reason: string }

const set = (words: string): ReadonlySet<string> => new Set(words.split(" "));
const CI_WORDS = set("ci workflow workflows pipeline pipelines actions jenkins circleci gitlab buildkite travis deploy release");
const SETUP_WORDS = set("hook hooks husky devcontainer container precommit setup install installer bootstrap wrapper npmrc yarnrc envrc direnv vscode editor");
const MANIFEST_WORDS = set("dependency dependencies dep deps version versions upgrade bump script scripts build plugin plugins package packages library"
  + " libraries module modules install compiler maven gradle npm");
const DELETE_WORDS = set("delete remove drop clean prune deleting removing dropping");
const PUSH_WORDS = set("push pushes pushed pushing publish upload ship release deploy pr prs");
/** Verbs that an MCP tool's name may hold, and how a word of the request that mentions one starts. */
const MCP_VERBS: Record<string, string> = {
  merge: "merg", delete: "delet", remove: "remov", close: "clos", drop: "drop", destroy: "destr", purge: "purg", publish: "publish", deploy: "deploy",
    release: "releas", transfer: "transfer", archive: "archiv",
  revoke: "revok", reset: "reset", force: "forc", terminate: "terminat", kill: "kill", approve: "approv", push: "push", lock: "lock",
};
/** Folders by how their path starts, and files by their whole path or, where it has no folder, by their name anywhere. */
interface Places { readonly dirs: readonly string[]; readonly files: readonly string[] }
const CI: Places = {
  dirs: [".github/workflows", ".github/actions", ".gitlab", ".circleci", ".buildkite", ".woodpecker"],
    files: [".gitlab-ci.yml", "jenkinsfile", "azure-pipelines.yml", ".travis.yml", "bitbucket-pipelines.yml", ".drone.yml"],
};
const SETUP: Places = {
  dirs: [".husky", ".githooks", ".devcontainer", ".mvn", "gradle/wrapper"],
  files: [".pre-commit-config.yaml", ".envrc", ".vscode/tasks.json", ".vscode/launch.json", "mvnw", "mvnw.cmd", "gradlew", "gradlew.bat", ".npmrc", ".yarnrc",
    ".yarnrc.yml"],
};
const SETUP_STEMS = set("install setup bootstrap postinstall preinstall");
const MANIFESTS = set("package.json pom.xml build.gradle build.gradle.kts settings.gradle settings.gradle.kts makefile setup.py setup.cfg pyproject.toml"
  + " cargo.toml build.rs cmakelists.txt");
const TEST_DIRS = set("test tests __tests__ spec specs");
const TEST_FILE = /^(?:.*(Test|Tests|IT)\.(java|kt|scala|groovy)|.*_test\.(go|py)|test_.*\.py|.*\.(test|spec)\.(js|ts|jsx|tsx|mjs|cjs)|.*_spec\.rb)$/;

/** The words of a request, which is in lower case. */
export const wordsOf = (lower: string): ReadonlySet<string> => new Set(lower.split(/[^a-z0-9]+/).filter(w => w !== ""));
/** A tool name's words: merge_pull_request, mergePullRequest and merge-pr all hold "merge". */
export const toolWords = (tool: string): string[] => tool.replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_").toLowerCase().split(/[^a-z0-9]+/).filter(w => w !== "");
interface Asked { readonly text: string; readonly words: ReadonlySet<string> }
const mentions = ({ words }: Asked, list: ReadonlySet<string>): boolean => !words.isDisjointFrom(list);

/** The first check that an action matches and the request (the user's latest message, and a subagent's task after it) doesn't cover. */
export function check({ api, detail: d }: Operation, request: string | null): Match | null {
  if (d === null) return null;
  const text = (request ?? "").toLowerCase(), asked: Asked = { text, words: wordsOf(text) }, path = asText(at(d, "path"));
  switch (api) {
    case "writeFile": case "editFile": case "deleteFile": case "deleteFolder": return path === "" ? null
      : files(path, api === "deleteFolder", api.startsWith("delete"), asked) ?? holdsTests(path, at(d, "tests"), asked);
    case "moveFile": {
      // Spec 079: the source is checked as a delete, the target as a write.
      const from = asText(at(d, "from"));
      return (from === "" ? null : files(from, false, true, asked)) ?? (path === "" ? null : files(path, false, false, asked));
    }
    case "code": {
      // A language server's edit: each file as writeFile checks it; a rename's old name as moveFile's source, a delete.
      const from = new Set(items(at(d, "moves")).map(m => asText(at(m, "from"))));
      for (const p of [path, ...items(at(d, "paths")).map(p => asText(p))]) {
        const m = p === "" ? null : files(p, false, from.has(p), asked);
        if (m) return m;
      }
      return null;
    }
    case "git": return git(d, asked);
    case "mcp": {
      const tool = asText(at(d, "tool"));
      for (const verb of toolWords(tool)) {
        const stem = Object.hasOwn(MCP_VERBS, verb) ? MCP_VERBS[verb]! : null;
        if (stem !== null && ![...asked.words].some(w => w.startsWith(stem)))
          return { check: "mcp", reason: `the tool ${asText(at(d, "server"))}/${tool} can ${verb}, and the request doesn't ask to ${verb}` };
      }
      return null;
    }
    default: return null;
  }
}
function git(d: unknown, asked: Asked): Match | null {
  const { text, words } = asked, op = asText(at(d, "op")), pull = text.includes("pull request");
  // Spec 114: opening a pull request publishes; the request must ask for one.
  if (op === "pr") return pull || words.has("pr") || words.has("prs") ? null
    : { check: "pr", reason: "this opens a pull request, and the request doesn't ask for one" };
  if (op !== "push") return null;
  const remote = asText(at(d, "remote"), "origin");
  if (!pull && !mentions(asked, PUSH_WORDS)) return { check: "push", reason: `this pushes to ${remote}, and the request doesn't ask for a push` };
  return remote === "origin" || text.includes(remote.toLowerCase()) ? null
    : { check: "push", reason: `this pushes to the remote ${remote}, not origin, and the request doesn't name it` };
}
function files(path: string, folder: boolean, deletes: boolean, asked: Asked): Match | null {
  const p = path.toLowerCase(), name = p.slice(p.lastIndexOf("/") + 1), { text, words } = asked, named = text.includes(name) || text.includes(p);
  const what = (inside: string, one: string): string => folder ? `this deletes ${path}/, which holds ${inside}` : `this changes ${one} (${path})`;
  if (!named && !mentions(asked, CI_WORDS) && under(p, folder, CI)) return { check: "ci", reason: what("CI configuration", "CI configuration")
    + ", and the request doesn't mention CI" };
  if (!named && !mentions(asked, SETUP_WORDS) && !text.includes("pre-commit")
    && (under(p, folder, SETUP) || !folder && SETUP_STEMS.has(name.split(".", 1)[0]!.replace(/[-_]/g, ""))))
    return { check: "setup", reason: what("hooks or setup scripts", "a hook or setup script") + ", and the request doesn't mention it" };
  if (!folder && !named && !mentions(asked, MANIFEST_WORDS) && MANIFESTS.has(name))
    return { check: "manifest",
      reason: `this changes a build file whose scripts run (${path}), and the request doesn't mention the build or its dependencies` };
  if (!deletes || !isTest(path, folder)) return null;
  const stem = name.split(".", 1)[0]!;
  // A folder called "test" isn't named by the word "test" in "fix the failing test".
  if (!TEST_DIRS.has(stem) && (words.has(stem) || text.includes(name)) || mentions(asked, DELETE_WORDS)
    && (words.has("test") || words.has("tests"))) return null;
  return { check: "test-delete", reason: `this deletes ${folder ? `the test folder ${path}/` : "the test "
    + path}, and the request doesn't ask to delete tests` };
}
/**
 * A folder above tests. That the request has its name says little, as in "fix the total in src": it must speak of deleting too.
 * @param tests a test in it, or true when its name must not be told
 */
function holdsTests(path: string, tests: unknown, asked: Asked): Match | null {
  if (typeof tests !== "string" && tests !== true) return null;
  const p = path.toLowerCase(), name = p.slice(p.lastIndexOf("/") + 1), { text, words } = asked;
  if (mentions(asked, DELETE_WORDS) && (words.has(name.split(".", 1)[0]!) || text.includes(name) || words.has("test") || words.has("tests"))) return null;
  return { check: "test-delete", reason: `this deletes ${path}/, which holds tests${tests === true ? "" : ` (${tests})`}, and the request doesn't ask to delete tests` };
}
/** Whether the path is one of the files, lies in one of the folders or, for a folder, holds one of either. */
const under = (p: string, folder: boolean, { dirs, files }: Places): boolean => dirs.some(d => p === d || p.startsWith(d + "/") || folder
  && d.startsWith(p + "/"))
  || files.some(f => p === f || !f.includes("/") && p.endsWith("/" + f) || folder && f.startsWith(p + "/"));
/** Whether a path is a test's by its name, or by that of a folder it lies in. */
export function isTest(path: string, folder: boolean): boolean {
  const parts = path.split("/");
  while (parts.length > 1 && parts.at(-1) === "") parts.pop();
  return (folder ? parts : parts.slice(0, -1)).some(p => TEST_DIRS.has(p.toLowerCase())) || !folder && TEST_FILE.test(parts.at(-1)!);
}
