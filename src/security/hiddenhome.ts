// Spec 216 (D-250): the credential files and folders other tools keep in the home, hidden from every child (D-048, D-213) and
// from the agent's path calls and git output wherever the workspace or a mount reaches them (the home as the workspace, a
// folder above it, a mounted home).
import * as Environment from "../events/environment.ts";
import * as P from "../events/paths.ts";

/** The user's keychain files, which no tool definition gives back either (D-220). */
export const KEYCHAINS = "Library/Keychains";

/**
 * What every child can't read under the home, relative to it: D-048's credential folders, and since spec 177 (D-213, F-06)
 * the credential files and folders other tools keep there. A user's own tool definition may give one back read-only, never
 * .jharness or KEYCHAINS.
 */
export const PATHS: readonly string[] = [
  ".jharness",
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gcloud",
  ".netrc",
  ".git-credentials",
  ".config/gh",
  ".config/hub",
  ".config/glab-cli",
  ".docker/config.json",
  ".kube/config",
  ".npmrc",
  ".yarnrc.yml",
  ".m2/settings.xml",
  ".m2/settings-security.xml",
  ".gradle/gradle.properties",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".pypirc",
  ".gem/credentials",
  ".terraform.d/credentials.tfrc.json",
  ".azure",
  ".config/op",
  ".vault-token",
  ".pgpass",
  ".my.cnf",
  ".s3cfg",
  ".boto",
  ".oci",
  ".composer/auth.json",
  ".config/composer/auth.json",
  ".huggingface/token",
  ".cache/huggingface/token",
  // Spec 186 (review R5 of PR #303): the XDG places of files above, and MySQL's login paths.
  ".config/git/credentials",
  ".local/share/gem/credentials",
  ".config/containers/auth.json",
  ".config/pnpm/rc",
  ".mylogin.cnf",
  // Spec 186 (review B4 of PR #303): pip (shipped) and Poetry index credentials, Bundler's, Terraform's CLI config,
  // NuGet's and Helm's registry logins.
  ".config/pip/pip.conf",
  ".pip/pip.conf",
  ".config/pypoetry/auth.toml",
  ".bundle/config",
  ".terraformrc",
  ".nuget/NuGet/NuGet.Config",
  ".config/helm/registry/config.json",
  // Spec 186 (review C1 of PR #303): where pip, Poetry, Helm, pnpm and glab keep the same files on macOS.
  "Library/Application Support/pip/pip.conf",
  "Library/Application Support/pypoetry/auth.toml",
  "Library/Preferences/helm/registry/config.json",
  "Library/Preferences/pnpm/rc",
  "Library/Application Support/glab-cli",
  // Spec 228: macOS's keychain files, and where Apple's upload tools look for App Store Connect API keys:
  // private keys in plain text (*.p8), which no deny glob matches.
  KEYCHAINS,
  ".appstoreconnect",
  ".private_keys",
  "private_keys",
];

/** The files and folders of PATHS that the XDG variables move, by the start they stand for. */
const XDG = { XDG_CONFIG_HOME: ".config/", XDG_DATA_HOME: ".local/share/", XDG_CACHE_HOME: ".cache/" };
/** Variables that name a file or folder itself. */
const DIRECT = [
  "GH_CONFIG_DIR", "GNUPGHOME", "CLOUDSDK_CONFIG", "AZURE_CONFIG_DIR", "AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE", "NETRC",
  "NPM_CONFIG_USERCONFIG", "npm_config_userconfig", "PGPASSFILE", "HF_TOKEN_PATH", "PIP_CONFIG_FILE", "TF_CLI_CONFIG_FILE",
  "HELM_REGISTRY_CONFIG",
];
/** Variables that name the folder a file is in. */
const INSIDE = [
  ["DOCKER_CONFIG", "config.json"], ["CARGO_HOME", "credentials"], ["CARGO_HOME", "credentials.toml"],
  ["GRADLE_USER_HOME", "gradle.properties"], ["HF_HOME", "token"],
] as const;

/**
 * Spec 186 (reviews B3 and C2 of PR #303): where the host's environment moves files and folders of PATHS, hidden besides the
 * default places. A relative or empty value is ignored, as the tools treat it as unset or relative to a folder they would
 * change to.
 */
export function envHidden(env: Readonly<Record<string, string | undefined>>): string[] {
  const out = new Set<string>();
  const add = (value: string | undefined, ...below: string[]): void => {
    if (value === undefined || !P.isAbsolute(value)) return;
    let base: string;
    try { base = P.normalize(P.of(value)); }
    catch { return; }
    for (const b of below) out.add(P.resolve(base, b));
  };
  for (const [v, start] of Object.entries(XDG)) add(env[v], ...PATHS.filter(h => h.startsWith(start)).map(h => h.slice(start.length)));
  for (const v of DIRECT) add(env[v], "");
  for (const [v, file] of INSIDE) add(env[v], file);
  for (const k of env["KUBECONFIG"]?.split(":") ?? []) add(k, "");
  return [...out];
}

/** Spec 186: `envHidden` of this host, read once when JHarness starts. */
export const HOST_ENV: readonly string[] = envHidden(Environment.all());
