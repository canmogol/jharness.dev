// One table of globs and files for everything that reads the deny list (D-255).
export const FILES = ["a/b/y", "a/vault/d/x", "a/vault/x", "a/vaults/x", "a/x", "b/a/vault/x", "b/vault/x", "b/x", "c/b/x/k", "top", "vault/x"];
/** Each glob and the files it denies. */
export const TABLE = new Map<string, string[]>();
const put = (denied: string[], ...globs: string[]): void => globs.forEach(g => TABLE.set(g, denied));
const inA = ["a/vault/d/x", "a/vault/x"], any = [...inA, "b/a/vault/x", "b/vault/x", "vault/x"], underA = ["a/b/y", ...inA, "a/vaults/x", "a/x"];
put([...inA, "a/vaults/x"], "a/v*/");
put([...inA, "b/vault/x"], "*/vault", "{a,b}/vault", "{a,b}/vault/");
put(FILES, "**", "**/", "/**", "*/", "/*");
put(["vault/x"], "//vault");
put([...inA, "b/a/vault/x"], "a/vault/**/");
put(underA, "/a/*/");
put([], "", "/", "./", ".", "//", "../vault");
// Every mark before and after each kind of body: from the top, and at every level.
for (const [body, top, every] of [["vault", ["vault/x"], any], ["a/vault", inA, [...inA, "b/a/vault/x"]], ["a/*", underA, [...underA, "b/a/vault/x"]],
  ["{a,b}/x", ["a/x", "b/x"], ["a/x", "b/x", "c/b/x/k"]]] as const)
  for (const prefix of ["", "/", "./", "**/", "/**/", "./**/"]) for (const suffix of ["", "/", "/**"])
    put([...prefix.includes("**") || prefix === "" && (body === "vault" || suffix === "/**") ? every : top], prefix + body + suffix);
/** rg takes a folder glob with no leading **\/ from the top only, and not a file x; the file policy drops both. */
export const RG_ALSO_FINDS = new Map([["vault/**", ["a/vault/d/x", "a/vault/x", "b/a/vault/x", "b/vault/x"]], ["a/vault/**", ["b/a/vault/x"]],
  ["a/*/**", ["a/x", "b/a/vault/x"]], ["{a,b}/x/**", ["a/x", "b/x", "c/b/x/k"]]]);
