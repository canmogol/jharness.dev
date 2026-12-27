# Specs

One folder for each feature: `spec.md` (what and why, with acceptance criteria), `plan.md` (how, with the constitution check) and `tasks.md`.

Specs 001 to 239 were written while JHarness was a Java program. The TypeScript version took over what they describe (D-310), so:

- **`spec.md` still says what JHarness does,** except where [product/differences.md](../product/differences.md) or a later spec says otherwise.
- **`plan.md` and `tasks.md` are about the Java code.** The classes, modules and commands they name are on branch `java` and at tag `v0.0.6`. A TypeScript file is mostly named after the Java class in lower case (`SessionLog.java` is `sessionlog.ts`); [product/architecture.md](../product/architecture.md) maps the modules to folders.
- They aren't rewritten. A change starts a new spec.

Specs 235 and 236 were built for Java and not merged; what they were for goes into new specs.
