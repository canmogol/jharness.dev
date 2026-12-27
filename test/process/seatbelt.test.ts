import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { MACH_ALLOWED, seatbeltProfile } from "../../src/process/seatbelt.ts";
import { cleanUp, file } from "../support/help.ts";
import { box, MAC, output, policyOf, PYTHON, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

/** User services a child has no use for: each acts for the user outside the sandbox. */
const OUTSIDE = ["com.apple.coreservices.launchservicesd", "com.apple.coreservices.appleevents", "com.apple.pasteboard.1", "com.apple.windowserver.active",
  "com.apple.SecurityServer", "com.apple.lsd.modifydb"];
const LOOKUP = `import ctypes, sys
libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
bp = ctypes.c_uint.in_dll(libc, 'bootstrap_port')
for name in sys.argv[1:]:
    port = ctypes.c_uint(0)
    kr = libc.bootstrap_look_up(bp, name.encode(), ctypes.byref(port))
    print(('FOUND ' if kr == 0 else 'refused %d ' % kr) + name)
`;

// With every lookup allowed, a child could ask any user service to act for it.
describe("MachServicesTest", () => {
  test("theProfileAllowsOnlyTheListedLookups", () => {
    const p = seatbeltProfile(policyOf(box()));
    expect(p).not.toContain("(allow mach-lookup)");
    expect(p.split("(allow mach-lookup").length).toBe(2);
    for (const n of MACH_ALLOWED) expect(p).toContain(`(global-name "${n}")`);
    for (const n of OUTSIDE) expect(MACH_ALLOWED).not.toContain(n as typeof MACH_ALLOWED[number]);
  });

  // The child asks launchd for each name with bootstrap_look_up, which asks the service for nothing.
  test.if(MAC)("aChildLooksUpOnlyTheListedServices", async () => {
    const b = box(), py = file(b.ws + "/lookup.py", LOOKUP), names = [...OUTSIDE, "com.apple.cfprefsd.agent", "com.apple.system.opendirectoryd.libinfo"];
    const o = (await output(await sandbox(policyOf(b)), `exec ${PYTHON} -I ${py} ${names.join(" ")}`)).split("\n");
    for (const n of OUTSIDE) expect(o.find(l => l.endsWith(" " + n))).toStartWith("refused ");
    expect(o).toContain("FOUND com.apple.cfprefsd.agent"); // a listed service stays reachable
    expect(o).toContain("FOUND com.apple.system.opendirectoryd.libinfo");
  });
});
