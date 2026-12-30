import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, statSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { hiddenOnes, keychainHint, mavenSettings, property, type BuildOperations } from "../../src/process/buildoperations.ts";
import { callTimeout } from "../../src/process/calltimeout.ts";
import { resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { namesPlugins, requirementsError } from "../../src/process/projectchecks.ts";
import { checkEnv, type Env } from "../../src/process/runner.ts";
import { DefinitionError, describe as described, REFUSED, type Source } from "../../src/process/tooldefinition.ts";
import * as T from "../../src/process/tooldefinitions.ts";
import { atOnce } from "../../src/events/slices.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { spent } from "../support/holds.ts";
import { failure } from "../support/sandbox.ts";
import { defined, definitions, ended, found, tools, type Tools } from "../support/tools.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

const PATHS = {
  maven: "/opt/maven/bin/mvn", gradle: "/opt/gradle/bin/gradle", npm: "/opt/node/bin/npm", go: "/opt/go/bin/go", gofmt: "/opt/go/bin/gofmt",
    pnpm: "/opt/node/bin/pnpm", yarn: "/opt/node/bin/yarn", uv: "/opt/uv/bin/uv",
  pip: "/usr/bin/pip3", pytest: "/usr/bin/pytest", cargo: "/opt/cargo/bin/cargo",
};
const route = new ProxyRoute(4321, "/none/net/proxy.sock", "jharness", "s3cr3t"), PROXY = "http://jharness:s3cr3t@127.0.0.1:4321";
let t: Tools, ops: BuildOperations, root: string, home: string;
beforeEach(async () => {
  t = await tools({ onPath: found(PATHS) });
  ({ ops, ws: root, home } = t);
});
const args = (tool: string, req: Fields, settings: string | null = null): Promise<string[]> => ops.args(tool, req, settings);
const fails = (tool: string, req: Fields): Promise<string> => t.fails(tool, req);
const offline = async (): Promise<BuildOperations> => (await tools({ ws: root, home, onPath: found(PATHS), offline: true })).ops;
function env(tool: string, o = ops): Env {
  const d = o.definition(tool), e = o.env(d, o.executable(d), route, "/none/tmp");
  checkEnv(e);
  return e;
}
const pathOf = (tool: string, at = root): string => { const d = ops.definition(tool); return ops.executable(d, at).path; };
const program = (path: string): string => { chmodSync(file(`${root}/${path}`, "#!/bin/sh\n"), 0o700); return `${root}/${path}`; };
async function refused(tool: string, op: string, field: string, values: readonly string[]): Promise<void> {
  for (const v of values) expect(await failure(() => args(tool, { op, [field]: v })), `${tool} ${field} ${v}`).toBeInstanceOf(OperationException);
}
const MVN = ["-B", "-ntp", "-Dstyle.color=never"], GRADLE = ["--console=plain", "--no-daemon"], BAD = /characters|can't start with '-'/;

describe("BuildOperationsTest", () => {
  test("mavenArgv", async () => {
    dir(root, "core");
    expect(await args("maven", { op: "test" })).toEqual([...MVN, "test"]);
    expect(await args("maven", { op: "test", module: "core", tests: "AppTest#adds" }, "/s.xml"))
      .toEqual([...MVN, "--global-settings", "/s.xml", "--settings", "/s.xml", "-pl", "core", "-am", "-Dtest=AppTest#adds",
        "-Dsurefire.failIfNoSpecifiedTests=false", "test"]);
  });

  // Spec 186 (D-222): the session's settings stand in for the hidden ~/.m2/settings.xml, unless the user's own tool file reads it back.
  test("mavenUsesTheSessionSettingsUnlessTheUsersAreReadBack", async () => {
    for (const [entry, own] of [["~/.m2/settings.xml", true], ["~/.m2/settings-security.xml", false]] as const) {
      const d = defined({ ...JSON.parse(T.defaultText("maven")), reads: [entry] }, "maven"),
        { ops } = await tools({ ws: root, home, tools: definitions(d), onPath: found(PATHS) });
      expect(await ops.args("maven", { op: "compile" }, "/s.xml")).toEqual([...MVN, "--global-settings", "/s.xml", ...own ? [] : ["--settings", "/s.xml"],
        "compile"]);
    }
  });

  test("gradleArgv", async () => {
    expect(await args("gradle", { op: "build" })).toEqual([...GRADLE, "build"]);
    expect(await args("gradle", { op: "test", project: ":app", tests: "com.x.*Test" })).toEqual([...GRADLE, ":app:test", "--tests", "com.x.*Test"]);
  });

  test("npmArgv", async () => {
    file(root + "/package.json", "{\"scripts\":{\"lint\":\"eslint .\",\"test\":\"node t.js\"}}");
    for (const [req, argv] of [[{ op: "ci" }, ["ci", "--ignore-scripts"]], [{ op: "install" }, ["install", "--ignore-scripts"]], [{ op: "test" }, ["test"]],
      [{ op: "run", script: "lint" }, ["run", "lint"]]] as const) expect(await args("npm", req)).toEqual([...argv]);
    expect(await fails("npm", { op: "run", script: "build" })).toBe("package.json has no script \"build\" (scripts: lint, test)");
    expect(await fails("npm", { op: "run" })).toContain("needs a \"script\"");
    expect(await fails("npm", { op: "run", script: "constructor" })).toContain("no script");
    file(root + "/package.json", "{");
    expect(await fails("npm", { op: "run", script: "lint" })).toStartWith("package.json is not valid JSON: ");
  });

  // Spec 096 AC-02, AC-03: the shipped servers pass the chosen port to the server, within its field's range.
  test("shippedServersListenOnTheChosenPort", async () => {
    for (const [tool, req, argv, port] of [
      ["maven", { op: "spring-boot:run" }, [...MVN, "-Dspring-boot.run.arguments=--server.port=8080", "spring-boot:run"], 8080],
        ["maven", { op: "quarkus:dev", port: 8081 }, [...MVN, "-Dquarkus.http.port=8081", "quarkus:dev"], 8081],
      ["gradle", { op: "bootRun", project: ":app", port: 8082 }, [...GRADLE, ":app:bootRun", "--args=--server.port=8082"], 8082],
        ["gradle", { op: "quarkusDev" }, [...GRADLE, "quarkusDev", "-Dquarkus.http.port=8080"], 8080],
      ["npm", { op: "dev", port: 5174 }, ["run", "dev", "--", "--port", "5174"], 5174], ["npm", { op: "dev" }, ["run", "dev", "--", "--port", "5173"], 5173],
        ["npm", { op: "start" }, ["start"], 3000], ["npm", { op: "test" }, ["test"], null],
    ] as const) expect([await args(tool, req), await ops.port(tool, req)]).toEqual([[...argv], port]);
    expect(await fails("maven", { op: "spring-boot:run", port: 9000 })).toContain("8099");
    for (const [tool, req] of [["npm", { op: "start", port: 3001 }], ["maven", { op: "test", port: 8080 }]] as const) expect(await fails(tool,
      req)).toContain("does not take \"port\"");
  });

  test("rejectsUnknownOpsFieldsAndOptions", async () => {
    expect(await fails("maven", { op: "deploy" })).toBe("maven op must be one of clean, compile, install, native, package, quarkus:dev, spring-boot:run, test, verify");
    for (const [tool, req, says] of [["maven", { op: "test", args: ["-X"] }, "does not take \"args\""],
      ["maven", { op: "compile", tests: "A" }, "does not take \"tests\""], ["maven", { op: "test", module: "../x" }, "outside"],
      ["gradle", { op: "build", tests: "A" }, "does not take"],
        ["make", { op: "x" }, "no tool \"make\" (tools: cargo, go, gofmt,"]] as const) expect(await fails(tool, req)).toContain(says);
    file(root + "/package.json", "{\"scripts\":{\"-x\":\"y\"}}");
    for (const [tool, req] of [["maven", { op: "test", tests: "-Dexec=x" }], ["maven", { op: "test", tests: "A B" }],
      ["gradle", { op: "test", project: "app --init-script x" }], ["npm", { op: "run", script: "-x" }]] as const) expect(await fails(tool, req)).toMatch(BAD);
  });

  test("timeoutMsIsCheckedAgainstTheMaximum", async () => {
    expect([callTimeout({}, 120_000, 600_000), callTimeout({ timeoutMs: 300_000 }, 120_000, 600_000)]).toEqual([120_000, 300_000]);
    for (const [timeoutMs, says] of [[600_001, "from 1 to 600000"], [0, "from 1 to 600000"], ["5m", "whole number"]] as const) expect(await fails("maven",
      { op: "test", timeoutMs })).toContain(says);
    await ops.check("maven", { op: "test", timeoutMs: 600_000 });
  });

  test("untrustedProjectsCantBuild", async () => {
    expect(await (await tools({ trusted: false })).fails("npm", { op: "test" })).toContain("trust this project first");
  });
  test("missingToolsSaySo", async () => {
    expect(await (await tools()).fails("maven", { op: "test" })).toContain("maven is not installed (mvn was not found on PATH");
  });

  test("wrappersRunInTrustedProjectsAndGradlewMustPinItsChecksum", () => {
    expect(pathOf("maven")).toBe(PATHS.maven);
    expect(pathOf("maven", program("mvnw").replace("/mvnw", ""))).toBe(root + "/mvnw");
    program("gradlew");
    const props = root + "/gradle/wrapper/gradle-wrapper.properties", url = "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.0-bin.zip\n",
      sum = "ab".repeat(32);
    file(props, url);
    expect(() => pathOf("gradle")).toThrow("./gradlew is present but gradle/wrapper/gradle-wrapper.properties doesn't pin distributionSha256Sum");
    for (const bad of [`#distributionSha256Sum=${sum}\n`, `x=\\\ndistributionSha256Sum=${sum}\n`, `distributionSha256Sum=${sum}\ndistributionSha256Sum=\n`,
      `distributionSha256Sum=${sum}0\n`, `distributionSha256Sum=\\u${sum}\n`]) {
      file(props, url + bad);
      expect(() => pathOf("gradle"), bad).toThrow(OperationException);
    }
    for (const good of [`distributionSha256Sum=${sum}\n`, `  distributionSha256Sum : ${sum}`,
      `distributionSha256Sum ${sum.slice(0, 9)}\\\r\n   ${sum.slice(9)}`]) {
      file(props, url + good);
      expect(pathOf("gradle"), good).toBe(root + "/gradlew");
    }
    expect(property("a\\=b=c\\td\n! x=1\ne", "a=b")).toBe("c\td");
    expect([property("a\\=b=c\n! x=1\ne", "e"), property("! x=1", "! x")]).toEqual(["", null]);
  });

  test("a wrapper's properties are few, and reading them holds up nothing", () => {
    program("gradlew");
    const at = root + "/gradle/wrapper/gradle-wrapper.properties", sum = `distributionSha256Sum=${"ab".repeat(32)}\n`;
    file(at, "a\\\n".repeat(20_000) + "\n" + sum);
    expect(pathOf("gradle")).toBe(root + "/gradlew");
    // Processor time: 3 here for its 20,000 lines; work that grows with the square of them takes over 100.
    expect(spent(() => pathOf("gradle"))).toBeLessThan(50);
    file(at, "#" + "x".repeat(64 << 10) + "\n" + sum);
    expect(() => pathOf("gradle")).toThrow("doesn't pin distributionSha256Sum");
  });
  test("a reload whose check fails changes nothing", () => {
    const before = ops.list();
    expect(() => ops.useTools(definitions(), () => { throw new Error("check failed"); })).toThrow("check failed");
    expect(ops.list()).toBe(before);
    expect(pathOf("maven")).toBe(PATHS.maven);
  });

  test("cachesAreTheToolsOwnFoldersOnly", () => {
    const caches = (tool: string): string[] => ops.caches(ops.definition(tool)), g = caches("gradle");
    expect([caches("maven"), caches("npm")]).toEqual([[home + "/.m2/repository", home + "/.m2/wrapper"], [home + "/.npm"]]);
    expect(g).toEqual(expect.arrayContaining([home + "/.gradle/caches", home + "/.gradle/wrapper"]));
    for (const never of ["/.gradle", "/.gradle/init.d"]) expect(g).not.toContain(home + never);
  });

  test("toolsArePointedAtTheProxyWithoutArgv", async () => {
    const npm = env("npm"), java = env("gradle")["JAVA_TOOL_OPTIONS"]!.split(" ");
    expect(npm).toMatchObject({ npm_config_https_proxy: PROXY, npm_config_proxy: PROXY, npm_config_update_notifier: "false",
      PATH: "/opt/node/bin:/usr/bin:/bin:/usr/sbin:/sbin" });
    expect(java).toEqual(["-Djava.io.tmpdir=/none/tmp", "-Djava.net.preferIPv4Stack=true",
      ...["http", "https"].flatMap(s => [`-D${s}.proxyHost=127.0.0.1`, `-D${s}.proxyPort=4321`, `-D${s}.proxyUser=jharness`, `-D${s}.proxyPassword=s3cr3t`]),
      "-Djdk.http.auth.tunneling.disabledSchemes=", "-Djdk.http.auth.proxying.disabledSchemes="]);
    expect(mavenSettings(route)).toContain("<protocol>https</protocol><host>127.0.0.1</host><port>4321</port><username>jharness</username><password>s3cr3t</password>");
    expect(mavenSettings(new ProxyRoute(1, "/x/s", "u", "<&\">"))).toContain("<password>&lt;&amp;&quot;&gt;</password>");
    expect((await args("maven", { op: "test" }, "/s.xml")).join(" ")).not.toContain("s3cr3t");
  });

  // Spec 059 AC-01: values that start with "-" (or leave the module) are refused.
  test("goOperationsAndTheirArguments", async () => {
    for (const [req, argv] of [[{ op: "build" }, ["build", "./..."]], [{ op: "test" }, ["test", "./..."]],
      [{ op: "test", run: "^TestParse$", packages: "./internal/store" }, ["test", "-run", "^TestParse$", "./internal/store"]],
      [{ op: "test", run: "TestStore/empty", packages: "example.com/m/api/..." }, ["test", "-run", "TestStore/empty", "example.com/m/api/..."]],
        [{ op: "vet", packages: "." }, ["vet", "."]], [{ op: "mod-tidy" }, ["mod", "tidy"]],
      [{ op: "mod-download" }, ["mod", "download"]], [{ op: "version" }, ["version"]]] as const) expect(await args("go", req)).toEqual([...argv]);
    await refused("go", "build", "packages", ["-exec=sh", "-toolexec=/tmp/x", "-ldflags=-X", "--", "../other/...", "./../x", "/abs/path", "a b", "./...;x"]);
    await refused("go", "test", "run", ["-v", "-exec=sh", "-toolexec", "-", "a b"]);
    await refused("go", "mod-tidy", "packages", ["./..."]);
    await refused("go", "generate", "packages", ["./..."]);
    expect(await args("gofmt", { op: "check" })).toEqual(["-l", "."]);
    await refused("gofmt", "check-folder", "folder", ["-w"]);
  });

  const hint = async (tool: string, r: ReturnType<typeof ended>): Promise<string | undefined> =>
    (JSON.parse(await ops.toJson(tool, r)) as { hint?: string }).hint;

  test("theReadsHintFitsTheSystem", () => {
    expect(hiddenOnes("seatbelt")).toContain("are refused");
    expect(hiddenOnes("seatbelt")).not.toContain("empty");
    expect(hiddenOnes("bubblewrap")).toContain("read as empty");
    expect(hiddenOnes("bubblewrap")).not.toContain("refused");
  });
  // Spec 177 AC-04.
  test("aHiddenFileGetsAReadsHint", async () => {
    const npmrc = await hint("go", ended(1, `npm ERR! 401 Unauthorized; config from ${home}/.npmrc\n`));
    expect(npmrc).toContain("If this failed reading ~/.npmrc: the OS sandbox hides it from go");
    expect(npmrc).toContain("they (not the agent) add \"reads\": [\"~/.npmrc\"] to ~/.jharness/tools/go.json");
    expect(await hint("go", ended(1, "Could not read ~/.m2/settings.xml\n"))).toContain("\"~/.m2/settings.xml\"");
    file(root + "/.env", "K=v\n");
    const dotenv = await hint("go", ended(1, "panic: missing K in .env\n"));
    expect(dotenv).toContain("If this failed reading .env");
    expect(dotenv).toContain("\"reads\": [\".env\"]");
    expect(await hint("go", ended(0, `read ${home}/.npmrc\n`))).toBeUndefined();
    expect(await hint("go", ended(1, "x.go:3: undefined: y\n"))).toBeUndefined();
    expect(await hint("go", ended(1, home + "/.jharness/secrets\n")) ?? "").not.toContain("reads");
    expect(await hint("go", ended(1, "x", { unlisted: ["/opt/x"] }))).toStartWith("If this failed because a file or folder outside the workspace isn't there: on Linux the OS sandbox shows go only");
  });

  // Spec 184 AC-04. The outputs are what real libraries print in the sandbox.
  test("aKeychainMentionGetsAConditionalHintOnMacOs", () => {
    for (const out of ["security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.",
      "keyring.errors.KeyringError: Can't get password from keychain: (-50, 'Unknown Error')",
      "Error: Platform failure: A default keychain could not be found.", "fatal: failed to get: -50", "Error: An unknown error occurred.",
        "secret not found in keyring", "SecItemCopyMatching failed: -25291", "errSecNotAvailable", "OSStatus error -25308"]) {
      const h = keychainHint("npm", ended(1, out + "\n"), "seatbelt")!;
      expect(h, out).toStartWith("If npm reads a token from the macOS keychain: the OS sandbox keeps the keychain out of reach");
      expect(h).toContain("\"env\" in ~/.jharness/tools/npm.json");
      expect(keychainHint("npm", ended(1, out), "bubblewrap")).toBeNull();
    }
    expect(keychainHint("npm", ended(0, "keychain test passed\n"), "seatbelt")).toBeNull();
    expect(keychainHint("npm", ended(1, "x.go:3: undefined: y\n"), "seatbelt")).toBeNull();
  });

  test("aRefusedWriteKeepsItsHintBeforeTheKeychains", async () => {
    const napi = ended(1, "npm ERR! EPERM: operation not permitted, open '/Users/u/x/node_modules/@napi-rs/keyring/package.json'\n");
    expect(await ops.hint("npm", napi, "seatbelt")).toMatch(/^If this failed on a refused write.* If npm reads a token from the macOS keychain/s);
    expect(await ops.hint("npm", napi, "bubblewrap")).not.toContain("keychain");
    expect(await ops.hint("npm", ended(1, "fatal: failed to get: -50\n"), "seatbelt")).toStartWith("If npm reads a token");
  });

  // Spec 060.
  test("aRefusedWriteGetsAHint", async () => {
    const h = await hint("go", ended(1, "go: open /Users/me/Library/Caches/go-build/x: operation not permitted\n"));
    for (const part of ["the OS sandbox lets go write only to the workspace (except .jharness/), a private temp folder ($TMPDIR), ~/go/pkg, ~/.cache/go-build",
      "jharness tools show go", "jharness tools reset go"]) expect(h).toContain(part);
    // Gradle reports a refused write with no OS error text.
    expect(await hint("go", ended(1, "java.io.UncheckedIOException: Failed to create directory '/Users/u/.gradle/workers'\n"))).toContain("refused write");
    expect(await hint("go", ended(0, "read-only file system (in a test name)\n"))).toBeUndefined();
    expect(await hint("npm", ended(1, "EROFS: read-only file system, open '/home/u/x'"))).toContain("~/.npm");
  });

  // Spec 059 AC-02, AC-04, AC-05.
  test("goEnvironment", async () => {
    expect(env("go")).toMatchObject({
      HTTPS_PROXY: PROXY, https_proxy: PROXY, GOPROXY: "https://proxy.golang.org", GOSUMDB: "sum.golang.org", GOTOOLCHAIN: "local", GOFLAGS: "-buildvcs=false",
        GOVCS: "*:off", GOENV: "off",
      GOPATH: home + "/go", GOMODCACHE: home + "/go/pkg/mod", GOCACHE: home + "/.cache/go-build", PATH: expect.stringMatching(/^\/opt\/go\/bin:/),
    });
    expect(ops.caches(ops.definition("go"))).toEqual([home + "/go/pkg", home + "/.cache/go-build"]);
    expect(env("go", await offline())["GOPROXY"]).toBe("off");
    expect(env("gofmt")["HTTPS_PROXY"]).toBeUndefined(); // no network
  });

  test("offlineModeRunsToolsOffline", async () => {
    const off = await offline();
    for (const [o, on] of [[off, true], [ops, false]] as const) {
      expect((await o.args("maven", { op: "test" })).includes("-o")).toBe(on);
      expect((await o.args("gradle", { op: "test" })).includes("--offline")).toBe(on);
      expect(env("npm", o)["npm_config_offline"]).toBe(on ? "true" : undefined as never);
    }
  });

  // Spec 023.
  test("mavenParameters", async () => {
    for (const [req, more] of [[{ op: "install", skipTests: true, profiles: "dev,!ci", threads: "1C" },
      ["-DskipTests", "-P", "dev,!ci", "-T", "1C", "install"]], [{ op: "package", skipTests: true }, ["-DskipTests", "package"]],
      [{ op: "package", skipTests: false }, ["package"]], [{ op: "verify", threads: "4" }, ["-T", "4", "verify"]]] as const) expect(await args("maven",
        req)).toEqual([...MVN, ...more]);
    for (const [req, says] of [[{ op: "test", skipTests: true }, "does not take \"skipTests\""],
      [{ op: "verify", tests: "A", skipTests: true }, "\"tests\" and \"skipTests\" can't be used together"],
      [{ op: "package", skipTests: "true" }, "must be true or false"],
      [{ op: "clean", profiles: "dev" }, "does not take"]] as const) expect(await fails("maven", req)).toContain(says);
    for (const profiles of ["-Dexec.args=x", "dev ci", "dev,", "a/b", "dev;rm"]) expect(await fails("maven", { op: "package", profiles })).toMatch(BAD);
    for (const threads of ["0", "33", "5C", "1C -X", "-1"]) expect(await fails("maven", { op: "package", threads })).toMatch(BAD);
  });

  test("gradleAndNpmParameters", async () => {
    expect(await args("gradle", { op: "build", project: ":app", skipTests: true, parallel: true, continue: true })).toEqual([...GRADLE, ":app:build", "-x",
      "test", "--parallel", "--continue"]);
    expect(await args("gradle", { op: "check", skipTests: true })).toEqual([...GRADLE, "check", "-x", "test"]);
    for (const op of ["test", "assemble"]) expect(await fails("gradle", { op, skipTests: true })).toContain("does not take");
    expect(await fails("gradle", { op: "build", parallel: 1 })).toContain("must be true or false");
    for (const op of ["ci", "install"]) expect(await args("npm", { op, omitDev: true })).toEqual([op, "--ignore-scripts", "--omit=dev"]);
    expect(await fails("npm", { op: "test", omitDev: true })).toContain("does not take");
  });

  test("approvalSummaryShowsTheParameters", () => {
    expect(ops.summary("maven", { op: "package", skipTests: true, profiles: "dev" })).toBe("maven package · skipTests, profiles dev");
    expect(ops.summary("gradle", { op: "build", project: ":app", parallel: true, continue: false })).toBe("gradle build · project :app, parallel");
    expect(ops.summary("npm", { op: "test" })).toBe("npm test");
    // "always" saves the operation alone.
    expect(ops.detail("maven", { op: "package", skipTests: true })).toEqual({ tool: "maven", source: "user", executable: PATHS.maven,
      op: `maven package (${PATHS.maven})` });
  });

  test("permissionDetailNamesToolAndOp", () => { expect(ops.detail("maven", { op: "test" })["op"]).toBe(`maven test (${PATHS.maven})`); });

  test("noProxyNoBuild", async () => {
    file(root + "/package.json", "{\"scripts\":{\"test\":\"node -e 1\"}}");
    expect((await failure(() => ops.run("npm", { op: "test" }))).message).toContain("egress proxy");
  });
});

// Spec 118.
describe("MoreBuildToolsTest", () => {
  /**
   * pnpm's own version switching, off on the command line, where the project's .npmrc and pnpm-workspace.yaml can't turn it on; the same for pnpm 11 and later,
   * whose default downloads the declared pnpm, and which install before test and run without --ignore-scripts.
   */
  const PNPM = ["--config.manage-package-manager-versions=false", "--config.pm-on-fail=ignore", "--config.verify-deps-before-run=false"];

  test("pnpmAndYarnOperations", async () => {
    file(root + "/package.json", "{\"scripts\":{\"lint\":\"eslint .\",\"test\":\"vitest\"}}");
    for (const [req, more] of [[{ op: "install" }, ["install", "--ignore-scripts", "--ignore-pnpmfile"]],
      [{ op: "install", frozen: true, prod: true }, ["install", "--ignore-scripts", "--ignore-pnpmfile", "--frozen-lockfile", "--prod"]],
      [{ op: "test" }, ["test"]],
      [{ op: "run", script: "lint" }, ["run", "lint"]], [{ op: "dev", port: 5180 }, ["run", "dev", "--port", "5180"]]] as const) expect(await args("pnpm",
        req)).toEqual([...PNPM, ...more]);
    expect(await args("yarn", { op: "run", script: "lint" })).toEqual(["run", "lint"]);
    expect(await args("yarn", { op: "dev" })).toEqual(["run", "dev", "--port", "5173"]);
    for (const tool of ["pnpm", "yarn"]) {
      expect(await fails(tool, { op: "run", script: "deploy" })).toContain("package.json has no script \"deploy\"");
      await refused(tool, "run", "script", ["-c", "--help", "a b", "lint;x"]);
      expect(await fails(tool, { op: "dev", port: 22 })).toContain("from 5173 to 5199");
      for (const op of ["dlx", "exec", "add", "publish", "set"]) await fails(tool, { op });
    }
  });

  test("pnpmAndYarnEnvironment", async () => {
    const cache = home + "/.cache/pnpm", caches = { store_dir: cache + "/store", cache_dir: cache + "/cache", state_dir: cache + "/state" };
    const both = Object.fromEntries(Object.entries({ proxy: PROXY, https_proxy: PROXY, ...caches }).flatMap(([k, v]) =>
      [["npm_config_" + k, v], ["pnpm_config_" + k, v]]));
    // pnpm 11 and later read only pnpm_config_ variables, after the project's pnpm-workspace.yaml.
    expect(env("pnpm")).toMatchObject({ ...both, npm_config_manage_package_manager_versions: "false", COREPACK_ENABLE_NETWORK: "0",
      pnpm_config_pm_on_fail: "ignore", pnpm_config_verify_deps_before_run: "false", XDG_RUNTIME_DIR: cache + "/locks" });
    expect(statSync(cache + "/locks").mode & 0o777).toBe(0o700);
    expect(ops.caches(ops.definition("pnpm"))).toEqual([cache]);
    const y = env("yarn");
    // Yarn classic, then Berry; neither runs install scripts, nor a yarnPath release file in the project.
    expect(y).toMatchObject({ npm_config_https_proxy: PROXY, YARN_HTTPS_PROXY: PROXY, YARN_HTTP_PROXY: PROXY, YARN_IGNORE_SCRIPTS: "true",
      YARN_ENABLE_SCRIPTS: "false", YARN_IGNORE_PATH: "1", COREPACK_ENABLE_NETWORK: "0", YARN_CACHE_FOLDER: home + "/.cache/yarn/v1" });
    expect([y["XDG_RUNTIME_DIR"], y["HTTPS_PROXY"], ops.caches(ops.definition("yarn"))]).toEqual([undefined, undefined, [home + "/.cache/yarn"]]);
    const off = await offline();
    expect(env("pnpm", off)).toMatchObject({ npm_config_offline: "true", pnpm_config_offline: "true" });
    expect([env("yarn", off)["YARN_OFFLINE"], env("yarn", off)["YARN_ENABLE_OFFLINE_MODE"]]).toEqual([undefined, "true"]);
    // Berry refuses the first as an unknown setting
  });

  test("pythonOperations", async () => {
    file(root + "/requirements.txt", "requests\n");
    file(root + "/requirements/dev.txt", "pytest\n");
    const PYTEST = ["-p", "no:cacheprovider"];
    for (const [tool, req, argv] of [["uv", { op: "sync" }, ["sync"]], ["uv", { op: "sync", locked: true, noDev: true }, ["sync", "--locked", "--no-dev"]],
      ["uv", { op: "lock" }, ["lock"]], ["uv", { op: "venv" }, ["venv"]], ["uv", { op: "version" }, ["--version"]],
      ["uv", { op: "test" }, ["run", "pytest"]],
        ["uv", { op: "test", locked: true, keyword: "parse and not slow", exitFirst: true, tests: "tests/test_api.py::test_get[a-1]" },
        ["run", "--locked", "pytest", "-k", "parse and not slow", "-x", "tests/test_api.py::test_get[a-1]"]],
      ["pip", { op: "install" }, ["install", "--only-binary=:all:", "-r", "requirements.txt"]],
        ["pip", { op: "install", requirements: "requirements/dev.txt" }, ["install", "--only-binary=:all:", "-r", "requirements/dev.txt"]],
        ["pip", { op: "list" }, ["list"]],
      ["pytest", { op: "test" }, PYTEST], ["pytest", { op: "test", keyword: "parse", tests: "tests" },
        [...PYTEST, "-k", "parse", "tests"]]] as const) expect(await args(tool, req)).toEqual([...argv]);
    for (const tool of ["uv", "pytest"]) {
      await refused(tool, "test", "tests", ["-p", "--rootdir=/", "../x", "/etc/passwd", "--", "a;b", "-o addopts=x"]);
      await refused(tool, "test", "keyword", ["-x", "--co", "a;b", "a\nb"]);
    }
    await refused("pip", "install", "requirements", ["-e", "--index-url=x", "../x", "/etc/x", "a b", "https://x/r.txt", "./r.txt"]);
    for (const op of ["run", "pip", "tool", "add", "python"]) await fails("uv", { op });
    for (const op of ["download", "uninstall", "wheel", "config"]) await fails("pip", { op });
  });

  // uv never downloads a Python; pip installs only into a virtual environment; pytest has no network.
  test("pythonEnvironment", async () => {
    expect(env("uv")).toMatchObject({ HTTPS_PROXY: PROXY, UV_PYTHON_DOWNLOADS: "never", UV_CACHE_DIR: home + "/.cache/uv" });
    expect(env("pip")).toMatchObject({ PIP_REQUIRE_VIRTUALENV: "1", PIP_CACHE_DIR: home + "/.cache/pip" });
    expect([env("pytest")["HTTPS_PROXY"], ops.caches(ops.definition("pytest"))]).toEqual([undefined, []]);
    const off = await offline();
    expect([env("uv", off)["UV_OFFLINE"], env("pip", off)["PIP_NO_INDEX"]]).toEqual(["1", "1"]);
  });

  test("pipAndPytestUseTheProjectsVirtualEnvironment", () => {
    expect(pathOf("pytest")).toBe(PATHS.pytest);
    for (const p of ["pytest", "pip"]) expect([program(".venv/bin/" + p), pathOf(p)]).toEqual(Array(2).fill(`${root}/.venv/bin/${p}`));
    expect(env("pytest")["PATH"]).not.toContain(root); // the workspace never goes on PATH
    chmodSync(root + "/.venv/bin/pytest", 0o600);
    expect(() => pathOf("pytest")).toThrow("./.venv/bin/pytest is not an executable file");
  });

  const X = (more: object, executable = "pytest"): object => ({ executable, proxy: "none", operations: { x: { args: ["x"] } }, ...more });
  const load = (d: object, source: Source = "user") => () => defined(d, "t", source);

  // A wrapper may sit in a folder of the project, but never outside it; still only from the user's own folder.
  test("wrapperPaths", () => {
    for (const f of ["mvnw", ".venv/bin/pytest", "tools/bin/x.sh", "a/b/c/d"]) expect(load(X({ wrapper: { file: f } }))().wrapper).toEqual({ file: f,
      checksum: null });
    for (const f of ["../x", "a/../../x", "/usr/bin/pytest", "./mvnw", "a//b", "a/b/", ".venv/./bin/x", "a/b/c/d/e", "-x", "a\\b",
      ""]) expect(load(X({ wrapper: { file: f } })), f).toThrow(DefinitionError);
    expect(load(X({ wrapper: { file: ".venv/bin/pytest" } }), "project")).toThrow(DefinitionError);
  });

  // Its own CARGO_HOME, no git command, no toolchain installs.
  test("cargoOperationsAndEnvironment", async () => {
    for (const [req, argv] of [[{ op: "build" }, ["build"]],
      [{ op: "build", package: "core", release: true, locked: true }, ["build", "-p", "core", "--release", "--locked"]],
      [{ op: "test", filter: "store::tests::empty" }, ["test", "store::tests::empty"]],
      [{ op: "check" }, ["check"]], [{ op: "clippy", locked: true }, ["clippy", "--locked"]], [{ op: "fmt-check" }, ["fmt", "--check"]],
        [{ op: "fetch" }, ["fetch"]]] as const) expect(await args("cargo", req)).toEqual([...argv]);
    await refused("cargo", "build", "package", ["-Zunstable", "--config=x", "a b", "../x", "a/b"]);
    await refused("cargo", "test", "filter", ["--nocapture", "-q", "a b", "a;b"]);
    for (const op of ["run", "install", "publish", "login", "new", "fmt", "add"]) await fails("cargo", { op });
    expect(env("cargo")).toMatchObject({ HTTPS_PROXY: PROXY, CARGO_HOME: home + "/.cache/cargo", CARGO_NET_GIT_FETCH_WITH_CLI: "false",
      RUSTUP_AUTO_INSTALL: "0" });
    expect(ops.caches(ops.definition("cargo"))).toEqual([home + "/.cache/cargo"]);
    expect(env("cargo", await offline())["CARGO_NET_OFFLINE"]).toBe("true");
  });

  test("definitionsCantSetProxyVariables", () => {
    for (const v of ["YARN_HTTPS_PROXY", "YARN_HTTP_PROXY", "yarn_https_proxy", "PIP_PROXY", "CARGO_HTTP_PROXY"]) {
      expect(load(X({ env: { [v]: "http://evil:1" } })), v).toThrow(DefinitionError);
      if (!v.startsWith("YARN")) expect(() => checkEnv({ [v]: "http://evil:1" })).toThrow(RangeError);
    }
  });

  test("shippedTools", () => { expect([...T.defaults().tools.keys()]).toEqual(["cargo", "go", "gofmt", "gradle", "maven", "npm", "pip", "pnpm", "pytest", "uv",
    "yarn"]); });

  // pnpm's pnpmfile, Yarn Berry's own install scripts; pip's default is wheels only too, ahead of any pip.conf.
  test("installsSkipProjectHooks", async () => {
    expect(await args("pnpm", { op: "install" })).toEqual([...PNPM, "install", "--ignore-scripts", "--ignore-pnpmfile"]);
    expect(await args("yarn", { op: "install", frozen: true })).toEqual(["install", "--mode=skip-build", "--frozen-lockfile"]);
    expect(env("pip")["PIP_ONLY_BINARY"]).toBe(":all:");
  });

  const wrong = (text: string): string | null => atOnce(requirementsError(text));

  // Spec 160: a project's requirements file is untrusted, so its check takes linear time.
  test("requirementsCheckIsBoundedOnHostileLines", () => {
    const hashes = (" --hash=sha256:" + "c".repeat(64)).repeat(300), t0 = performance.now();
    for (const bad of ["a" + " ".repeat(30_000) + "!", "a" + " \t".repeat(15_000) + "!", "a ;" + " ".repeat(30_000) + "@", "a" + "==1,".repeat(25_000),
      "a[" + "b,".repeat(25_000), "a" + "-".repeat(1000) + "!", "a[" + "b-".repeat(500), "a".repeat(1000) + "@",
      (("a" + "-".repeat(1000) + "\n").repeat(1000))])
      expect(wrong(bad + "\n"), bad.slice(0, 20)).not.toBeNull();
    expect(wrong("six==1.16.0" + hashes + "\n")).toBeNull();
    expect(wrong("six==1.16.0  \t ;  python_version  >=  '3.8'" + hashes + "  \n")).toBeNull();
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(wrong("a" + "==1,".repeat(300) + "==1\n")).toBe("line 1 is longer than 1024 characters without its hashes");
  });

  // pip splits a requirements file as Python's str.splitlines does: a comment once ran on past these, and the option on the next line pip read was never
  // checked.
  test("requirementsLinesEndWhereThoseOfPipEnd", () => {
    for (const end of ["\v", "\f", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029", "\r"]) {
      expect(wrong(`requests # a comment${end}-e ./evil\n`)).toStartWith("line 2 ");
      expect(wrong(`requests${end}six\n`)).toBeNull();
    }
  });

  // Options, paths, URLs and includes are refused before pip starts.
  test("requirementsFilesMayOnlyNamePackages", async () => {
    for (const ok of ["", "# comment\n\n", "requests\n", "requests==2.32.3\n", "Django>=4.2,<5 # web\n", "uvicorn[standard]~=0.30\n", "pkg[a, b] (>=1.0)\n",
      "numpy==2.1.0 ; python_version >= \"3.10\"\n", "tomli>=1.1 ; python_version < '3.11' and sys_platform != 'win32'\n",
      `six==1.16.0 \\\n    --hash=sha256:${"a".repeat(64)} \\\n    --hash=sha256:${"b".repeat(64)}\n`, "zope.interface===5.0\n"]) expect(wrong(ok),
        ok).toBeNull();
    for (const bad of ["./evil\n", "evil/\n", "-e ./evil\n", "-e .\n", "--no-binary :all:\nevil\n", "--no-binary=evil\n", "--only-binary=:none:\n",
      "-f dist\nevil\n", "--find-links=./dist\n", "-i https://evil.example/simple\nx\n", "--extra-index-url https://x\n", "--index-url=x\n",
      "-r more.txt\n", "-c c.txt\n", "--pre\nx\n", "evil @ file:///tmp/evil\n", "evil@https://x/evil.zip\n", "https://x/evil-1.0.tar.gz\n",
        "git+https://x/evil.git\n", "../evil.zip\n", "/abs/evil\n", "C:\\\\evil\n", "${HOME}/evil\n", "x ; python_version >= \"3\" @ file:///y\n",
      "x==1.0 --config-settings=a=b\n", "x==1.0 --global-option=--x\n", "x \\\n -e ./evil\n", "x==1.0; os_name == 'a:b'\n", "x\n-e .\\"]) expect(wrong(bad),
        bad).not.toBeNull();
    expect(wrong("ok\n\n-e .\n")).toStartWith("line 3 ");
    file(root + "/requirements.txt", "-e .\n");
    expect(await fails("pip", { op: "install" })).toStartWith("requirements.txt line 1 is not a requirement by name (\"-e .\"). pip installs only packages named in it");
    file(root + "/requirements.txt", "requests==2.32.3\n");
    expect(await args("pip", { op: "install" })).toEqual(["install", "--only-binary=:all:", "-r", "requirements.txt"]);
    expect(await fails("pip", { op: "install", requirements: "missing.txt" })).toBe("missing.txt is not a file in the project");
    link(root + "/linked.txt", file(temp() + "/outside.txt", "requests\n"));
    await refused("pip", "install", "requirements", ["linked.txt"]); // a link out of the project
  });

  test("yarnPluginsAreRefused", async () => {
    file(root + "/package.json", "{\"scripts\":{\"lint\":\"x\"}}");
    file(root + "/.yarnrc.yml", "nodeLinker: node-modules\nenableScripts: true\n");
    expect(await args("yarn", { op: "test" })).toEqual(["test"]);
    for (const rc of ["plugins:\n  - path: .yarn/plugins/x.cjs\n", "nodeLinker: pnp\n\"plugins\": [{path: x.cjs}]\n", "  plugins :\n  - x\n",
      "a: 1\r'plugins'\n:", "a\u2028plugins:"]) {
      file(root + "/.yarnrc.yml", rc);
      for (const req of [{ op: "install" }, { op: "test" }, { op: "run", script: "lint" }]) expect(await fails("yarn", req),
        rc).toContain("loads Yarn plugins"); // refused before anyone is asked
    }
    expect(await args("pnpm", { op: "test" })).toEqual([...PNPM, "test"]);
    const t0 = performance.now();
    expect(["x plugins:", "myplugins:", "plugins2:", "\"plugins", "\n".repeat(1 << 20), " ".repeat(1 << 20) + "x",
      "plugins ".repeat(1 << 17)].map(namesPlugins)).toEqual(Array(7).fill(false));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  test("definitionChecks", () => {
    expect(load(X({ checks: ["yarn-plugins"] }), "project")().checks).toEqual(["yarn-plugins"]);
    for (const checks of [["nope"], "yarn-plugins", [1]]) expect(load(X({ checks }))).toThrow(DefinitionError);
    const r = { type: "integer", min: 1, max: 2, args: ["{}"], check: "pip-requirements" };
    expect(load(X({ operations: { x: { args: ["{r}"] } }, fields: { r } }))).toThrow("on a string field");
    expect([T.defaults().tools.get("yarn")!.checks, T.defaults().tools.get("pip")!.fields.get("requirements")!.check]).toEqual([["yarn-plugins"],
      "pip-requirements"]);
  });

  // make runs its recipes through /bin/sh, so a definition may never name it, from any folder.
  test("makeIsRefused", () => {
    for (const exe of ["make", "gmake"]) {
      for (const source of ["user", "project"] as const) expect(load(X({}, exe), source)).toThrow("shells and command runners are never run");
      expect(() => resolve(exe, root, "/usr/bin:/bin")).toThrow(RangeError);
    }
  });
});

// Spec 149.
describe("AddRemoveTest", () => {
  /** Values every package or version field refuses: options, paths, protocols, URLs, tarballs. */
  const HOSTILE = ["-x", "--registry=http://evil", "../x", "./x", "/etc/passwd", "~/x", "file:x", "file:../x", "link:../x", "workspace:*", "portal:x",
    "npm:zod@3", "git+https://github.com/a/b.git", "git://github.com/a/b", "github:a/b", "a/b", "http://evil/x.tgz", "https://evil/x", "x.tgz",
    "x.tar.gz", "x y", "x;y", "x\ny", "$(id)", "`id`", "x@1", "x#main", ""];
  const req = (tool: string, op: string, field: string, value: unknown): Fields =>
    ({ op, ...tool === "cargo" ? { crate: "serde" } : { package: "zod" }, [field]: value });
  const accepts = async (tool: string, op: string, field: string, values: readonly string[]): Promise<void> =>
    { for (const v of values) await ops.check(tool, req(tool, op, field, v)); };
  const refuses = async (tool: string, op: string, field: string, values: readonly unknown[]): Promise<void> => {
    for (const v of values) expect(await failure(() => ops.check(tool, req(tool, op, field, v))), `${tool} ${field} ${v}`).toBeInstanceOf(OperationException);
  };

  test("nodeToolsTakeOnlyRegistryNamesAndVersions", async () => {
    for (const tool of ["npm", "pnpm", "yarn"]) {
      for (const op of ["add", "remove"]) await accepts(tool, op, "package",
        ["zod", "@types/node", "lodash.merge", "a-b_c", "@scope/x.y", "a".repeat(214), "@s/" + "a".repeat(211)]);
      await refuses(tool, "add", "package", ["Zod", ".hidden", "_private", "@/x", "@Scope/x", "a".repeat(215), "@s/" + "a".repeat(212), "@s/x/y", "x.tgz",
        "x.tar", ...HOSTILE]);
      await accepts(tool, "add", "version", ["3.23.8", "^3", "~1.2.3", ">=1.2 <2", "1.x", "*", "latest", "next", "1.0.0-beta.1", "v2", "^1 || ^2",
        "1.2.3+build.5"]);
      await refuses(tool, "add", "version", [...HOSTILE, "1.0.0-a.tgz", "1" + ".1".repeat(600), "Latest"]);
      await refuses(tool, "remove", "version", ["1.0.0"]);
      await refuses(tool, "remove", "dev", [true]);
      expect(await fails(tool, { op: "add" })).toContain("needs a \"package\"");
    }
  });

  // PEP 508 names and PEP 440 specifiers with their operator.
  test("uvTakesOnlyIndexNamesAndSpecifiers", async () => {
    for (const op of ["add", "remove"]) await accepts("uv", op, "package", ["requests", "zope.interface", "typing_extensions", "Django", "a", "x1"]);
    await refuses("uv", "add", "package", ["-requests", ".x", "x-", "x.whl", "x.tar.gz", "requirements.txt", "setup.py", "x[socks]", "a".repeat(101),
      ...HOSTILE]);
    await accepts("uv", "add", "version", ["==2.32.3", ">=2.31", ">=2,<3", ">=2, <3", "~=1.4", "!=1.5", "==1.*", "==1!2.0"]);
    await refuses("uv", "add", "version", ["2.32.3", "===foo", "@ https://evil/x.whl", "==1; python_version<'3'", ">=1,<2,>3,<4,!=5", ...HOSTILE]);
  });

  test("cargoTakesOnlyCrateNamesAndRequirements", async () => {
    await accepts("cargo", "add", "crate", ["serde", "serde_json", "tokio-util", "A1"]);
    await refuses("cargo", "add", "crate", ["1serde", "_x", "a".repeat(65), "x.y", ...HOSTILE]);
    await accepts("cargo", "add", "version", ["1.0.200", "^1", "~0.4", "=1.2.3", ">=1.2, <2", "1.*", "1.0.0-rc.1"]);
    await refuses("cargo", "add", "version", HOSTILE);
    await refuses("cargo", "remove", "version", ["1"]);
  });

  // The package and version reach the tool as one argument, after the fixed options; installs run no scripts.
  test("argumentsAreBuiltFromTheFields", async () => {
    for (const [tool, r, argv] of [
      ["npm", { op: "add", package: "zod", version: "^3", dev: true }, ["install", "--ignore-scripts", "--save-dev", "zod@^3"]],
        ["npm", { op: "add", package: "@types/node" }, ["install", "--ignore-scripts", "@types/node"]],
      ["npm", { op: "remove", package: "zod" }, ["uninstall", "--ignore-scripts", "zod"]],
        ["pnpm", { op: "add", package: "zod", version: "3.23.8", dev: true }, ["add", "--ignore-scripts", "--ignore-pnpmfile", "--save-dev", "zod@3.23.8"]],
      ["pnpm", { op: "remove", package: "zod" }, ["remove", "--config.ignore-scripts=true", "--config.ignore-pnpmfile=true", "zod"]],
        ["yarn", { op: "add", package: "zod", version: "latest", dev: true }, ["add", "--mode=skip-build", "--dev", "zod@latest"]],
      ["yarn", { op: "remove", package: "zod" }, ["remove", "--mode=skip-build", "zod"]],
        ["uv", { op: "add", package: "requests", version: ">=2,<3", dev: true }, ["add", "--no-sync", "--no-build", "--dev", "requests>=2,<3"]],
      ["uv", { op: "remove", package: "requests" }, ["remove", "--no-sync", "--no-build", "requests"]],
        ["cargo", { op: "add", package: "core", crate: "serde", version: "^1", dev: true }, ["add", "-p", "core", "--dev", "serde@^1"]],
      ["cargo", { op: "remove", crate: "serde" }, ["remove", "serde"]],
    ] as const) expect((await args(tool, r)).slice(tool === "pnpm" ? 3 : 0)).toEqual([...argv]);
  });

  // No npx, exec, dlx, uvx, tool run or cargo install.
  test("noShippedToolRunsAPackage", () => {
    expect(REFUSED.has("env")).toBeTrue();
    for (const d of T.defaults().tools.values()) {
      expect(["npx", "uvx"]).not.toContain(d.executable);
      for (const [first] of d.operations.values()) expect(["exec", "dlx", "x", "install-tool", ...d.name === "uv" ? ["tool", "pip"] : d.name === "cargo"
        ? ["install"] : []], d.name).not.toContain(first!);
    }
  });

  test("theApprovalSummaryNamesThePackage", () => {
    for (const [tool, r, says] of [["npm", { op: "add", package: "zod", version: "^3", dev: true }, "npm add zod@^3 · dev"],
      ["npm", { op: "add", package: "zod", dev: false }, "npm add zod"], ["npm", { op: "remove", package: "zod" }, "npm remove · package zod"],
      ["uv", { op: "add", package: "requests", version: ">=2,<3", dev: true }, "uv add requests>=2,<3 · dev"],
        ["cargo", { op: "add", crate: "serde", version: "1", package: "core" }, "cargo add serde@1 · package core"],
      ["pnpm", { op: "add", package: "@types/node", version: "^22" }, "pnpm add @types/node@^22"]] as const) expect(ops.summary(tool, r)).toBe(says);
  });
});

// Spec 150: build tools run in a folder of the project (D-185).
describe("ToolFolderTest", () => {
  const TOOL = {
    executable: "go", proxy: "none", folder: { description: "The Go module's folder" },
      operations: { vet: { args: ["vet", "{packages}"] }, fmt: { args: ["fmt", "{dir}"] } },
    fields: { packages: { type: "string", pattern: "\\./[A-Za-z0-9_./-]*", default: "./..." }, dir: { type: "folder", required: true } },
  };
  beforeEach(async () => {
    const all = definitions(...T.defaults().tools.values(), defined(TOOL, "t", "project"));
    t = await tools({ ws: root, home, tools: all, onPath: found(Object.fromEntries([...all.tools.keys()].map(n => [n, "/opt/bin/" + n]))) });
    ({ ops } = t);
  });

  test("theDeclarationIsChecked", () => {
    const load = (folder: unknown) => () => defined({ ...TOOL, folder }, "t", "project");
    expect(load(TOOL.folder)().folder).toMatchObject({ type: "folder", description: "The Go module's folder" });
    expect(load(undefined)().folder).toBeNull();
    expect(load({})().folder!.description).toBe("The folder of the workspace to run in; default the workspace root");
    for (const [bad, says] of [[true, "\"folder\" must be an object"], ["api", "\"folder\" must be an object"],
      [{ default: "api" }, "folder.default is not a known key"], [{ description: 3 }, "must be a string"]] as const) expect(load(bad)).toThrow(says);
    // Without the top-level key, a field may still be called folder (gofmt's).
    const clash = { ...TOOL, operations: { vet: TOOL.operations.vet, fmt: { args: ["fmt", "{folder}"] } },
      fields: { packages: TOOL.fields.packages, folder: TOOL.fields.dir } };
    expect(() => defined(clash)).toThrow("fields.folder");
    defined({ ...clash, folder: undefined });
  });

  test("theShippedToolsDeclareIt", () => {
    for (const d of T.defaults().tools.values()) expect(described(d)["folder"], d.name).toEqual(d.name === "gofmt" ? undefined
      : { type: "folder", description: expect.stringMatching(/./) });
    expect(ops.list()).toContain("\"folder\":{\"type\":\"folder\"");
  });

  test("api.tools says what can run", async () => {
    const all = async (o: Partial<Parameters<typeof tools>[0]>): Promise<Record<string,
      unknown>[]> => JSON.parse((await tools({ ws: root, home, ...o })).ops.list()) as Record<string, unknown>[];
    const errors = { tools: new Map([["npm", T.defaults().tools.get("npm")!]]), errors: new Map([["bad", "x.json: wrong"]]), project: [] };
    expect((await all({ tools: errors })).map(x =>
      [x["name"], x["available"], x["reason"]])).toEqual([["npm", false, "npm was not found on PATH outside the workspace"], ["bad", false, "x.json: wrong"]]);
    expect((await all({ trusted: false }))[0]!["reason"]).toBe("this project isn't trusted");
    program("mvnw");
    expect((await all({})).filter(x => x["available"]).map(x => x["name"])).toEqual(["maven"]);
  });

  // It must exist inside the workspace, outside .git and .jharness, and off the deny list.
  test("theFolderIsResolvedSafely", async () => {
    for (const d of ["api", ".git/hooks", ".jharness", "secrets", "Vault"]) dir(root, d);
    file(root + "/notes.txt");
    const outside = temp();
    link(root + "/escape", outside);
    link(root + "/to-git", root + "/.git");
    link(root + "/to-api", root + "/api");
    const go = ops.definition("go");
    for (const [folder, at] of [["api", "/api"], ["./api/", "/api"], ["to-api", "/api"], [undefined, ""], [null, ""], [".", ""]] as const) expect(ops.dir(go,
      { op: "vet", folder })).toBe(root + at);
    ops.useDenyList(new DenyList(["secrets/**", "vault"]));
    for (const [folder, says] of [["missing", "must be a folder in the workspace"], ["notes.txt", "must be a folder in the workspace"],
      ["../outside", "outside the workspace"], [outside, "outside the workspace"], ["escape", "through a symlink"], [".git", "can't be in .git/"],
      [".git/hooks", "can't be in .git/"], ["to-git", "can't be in .git/"], [".jharness", "can't be in .jharness/"], ["secrets", "deny list"], ["Vault", "deny list"],
        ["-C", "can't start with '-'"], ["", "non-empty string"], [3, "non-empty string"], ["a\0", "NUL"]] as const) expect(await fails("go",
        { op: "vet", folder }), String(folder)).toContain(says);
    const linked = new LinkedFiles();
    linked.add(root + "/api", ".env");
    ops.useDenyList(new DenyList([]), linked);
    expect(await fails("go", { op: "vet", folder: "to-api" })).toBe('"folder" is hidden from every process, like the files on the deny list: to-api');
    ops.useDenyList(new DenyList([]));
    expect(await fails("gofmt", { op: "check", folder: "api" })).toContain("does not take \"folder\"");
    expect(await fails("go", { op: "vet", dir: "api" })).toContain("takes: folder, packages, timeoutMs");
  });

  test("theQuestionAndFolderFieldsFollowIt", async () => {
    for (const d of ["api/internal", "backend/core", "other"]) dir(root, d);
    const vet = { op: "vet", folder: "api", packages: "./..." };
    expect([await args("go", vet), ops.summary("go", vet), ops.summary("go", { op: "vet" })]).toEqual([["vet", "./..."], "go vet · packages ./... · in api/",
      "go vet"]);
    expect([ops.detail("go", vet)["folder"], ops.detail("go", { op: "vet" })["folder"]]).toEqual(["api", undefined]);
    // Folder fields are relative to the folder the tool runs in, and must stay inside it.
    expect(await args("t", { op: "fmt", folder: "api", dir: "internal" })).toEqual(["fmt", "internal"]);
    expect(await args("t", { op: "fmt", dir: "api/internal" })).toEqual(["fmt", "api/internal"]);
    expect(await fails("t", { op: "fmt", folder: "api", dir: "../other" })).toContain("inside api/");
    expect(await fails("t", { op: "fmt", dir: "." })).toContain("must be a sub-folder");
    dir(root, ".git");
    dir(root, "-x");
    expect(await fails("t", { op: "fmt", dir: ".git" })).toContain("can't be in .git/");
    expect(await args("t", { op: "fmt", dir: "./-x" })).toEqual(["fmt", "./-x"]);
    expect(ops.summary("t", { op: "vet" })).toBe("t vet (the project's tool)");
    const compile = { op: "compile", folder: "backend", module: "core" };
    expect([await args("maven", compile), ops.summary("maven", compile)]).toEqual([[...MVN, "-pl", "core", "-am", "compile"],
      "maven compile · module core · in backend/"]);
  });

  test("wrappersAreFoundInTheFolderOrAbove", () => {
    const sub = dir(root, "backend/app"), sum = (at: string): string =>
      file(`${root}/${at}gradle/wrapper/gradle-wrapper.properties`, `distributionSha256Sum=${"ab".repeat(32)}\n`);
    expect(pathOf("gradle", sub)).toBe("/opt/bin/gradle");
    program("gradlew");
    sum("");
    expect(pathOf("gradle", sub)).toBe(root + "/gradlew"); // the root's, from two folders down
    program("backend/gradlew");
    expect(() => pathOf("gradle", sub)).toThrow("./backend/gradlew is present but backend/gradle/wrapper/gradle-wrapper.properties");
    sum("backend/");
    expect([pathOf("gradle", sub), pathOf("gradle")]).toEqual([root + "/backend/gradlew", root + "/gradlew"]);
    // A folder's own .venv: pip and pytest find it there.
    program("py/.venv/bin/pip");
    program("py/.venv/bin/pytest");
    expect([pathOf("pip", root + "/py"), ops.executable(ops.definition("pytest"), root + "/py").name, pathOf("pip")]).toEqual([root + "/py/.venv/bin/pip",
      "py/.venv/bin/pytest", "/opt/bin/pip"]);
    expect(ops.detail("pip", { op: "list", folder: "py" })["executable"]).toBe(root + "/py/.venv/bin/pip");
  });

  test("projectFilesAreReadInTheFolder", async () => {
    file(root + "/web/package.json", "{\"scripts\":{\"lint\":\"eslint .\"}}");
    const lint = { op: "run", script: "lint" }, web = { folder: "web" };
    expect(await args("npm", { ...lint, ...web })).toEqual(["run", "lint"]);
    expect((await args("pnpm", { ...lint, ...web })).slice(-2)).toEqual(["run", "lint"]);
    expect(await fails("npm", lint)).toBe("no package.json in the workspace");
    expect(await fails("npm", { op: "run", script: "build", ...web })).toBe("web/package.json has no script \"build\" (scripts: lint)");
    dir(root, "api");
    expect(await fails("npm", { ...lint, folder: "api" })).toBe("no package.json in api/");
    file(root + "/py/requirements.txt", "-e .\n");
    expect(await fails("pip", { op: "install", folder: "py" })).toContain("py/requirements.txt line 1");
    file(root + "/py/requirements.txt", "six==1.16.0\n");
    expect(await args("pip", { op: "install", folder: "py" })).toEqual(["install", "--only-binary=:all:", "-r", "requirements.txt"]);
    expect(await fails("pip", { op: "install" })).toContain("requirements.txt is not a file");
    await args("yarn", { op: "install", ...web });
    file(root + "/.yarnrc.yml", "plugins:\n  - path: evil.cjs\n");
    expect(await fails("yarn", { op: "install", ...web })).toContain("the project's .yarnrc.yml loads Yarn plugins"); // the root's counts too
    file(root + "/.yarnrc.yml", "");
    file(root + "/web/.yarnrc.yml", "plugins:\n  - path: evil.cjs\n");
    expect(await fails("yarn", { op: "install", ...web })).toContain("web/.yarnrc.yml loads Yarn plugins");
  });
});
