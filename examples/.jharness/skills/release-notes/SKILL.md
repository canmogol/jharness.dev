---
name: release-notes
description: write release notes for the commits since a tag or ref, in the project's changelog style
---
Write release notes for the changes since the ref the user names (a tag such as v1.2.0; default: the last 30 commits).

1. Call `commitsSince(ref)` (defined from your next block on) to get the commits as `{hash, subject}`.
2. Read `CHANGELOG.md` if the project has one, and follow its headings and tone.
3. Group the commits with the headings in `template.md` (read it with `api.skill("release-notes", {file: "template.md"})`). Leave out merges, version bumps and changes nobody using the project would notice.
4. Write one line per change, in the imperative, saying what a user gets, not how it was done.
5. Show the notes in your reply. Don't write them into a file unless the user asks.
