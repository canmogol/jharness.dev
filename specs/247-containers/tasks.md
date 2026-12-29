# Tasks 247 — JHarness in containers and Kubernetes pods, with its full sandbox

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-28

- [x] T001 The seccomp file, its script and pinned base, the check in `lint` (AC-02)
- [x] T002 The AppArmor file in both forms; what each of the additions is needed for, and what stays refused (AC-03, AC-04)
- [x] T003 The CI job `container`: both profiles on the runner, the engine's suites in a container, on both processors (AC-01, AC-20)
- [x] T004 `/proc` for children: tests of what they see first, then the choice and the covers; `sandbox.os` (AC-06 to AC-08)
- [x] T005 The security suite, the leak test and `test/process` in the container job, with a check of what was skipped (AC-20)
- [x] T006 Messages for a missing profile, a node without user namespaces, and root (AC-13)
- [x] T007 `-p` ends with 2 before a request, after Q-2 (AC-14)
- [x] T008 Finding the memory limit, on made-up cgroup folders and real containers (AC-09)
- [x] T009 Heap limits and notices from it; the bombs (AC-10, AC-11)
- [x] T010 The watch over the whole pod; builds that eat memory (AC-12)
- [x] T011 The image, its script and check (AC-15)
- [x] T012 `install-node.sh`, its check on Ubuntu 22.04, 24.04, Debian 12 and 13, and the DaemonSet (AC-05)
- [x] T013 The three pod examples and the job `pod` on k3s (AC-01, AC-16 to AC-18)
- [x] T014 The release workflow: image, scan, bill of materials, a trial; publishing and attesting after Q-1 (AC-19)
- [x] T015 `docs/containers.md`, user guide, `SECURITY.md`, threat model, testing docs, notices, release test (AC-21)
- [x] T016 The decision, Article III's sentence and the questions' rows, after the user's answers (AC-21)
- [x] T017 Independent review with a design attack list first: the covers, the profiles, the watch (AC-04, AC-06, AC-12)
- [ ] T018 `containers/check.yaml` on the user's cluster, with its nodes as answered in Q-3 (AC-01, AC-05); it needs the first image that a release has published
