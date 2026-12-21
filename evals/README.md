# evals

Tasks for `scripts/eval.py`; see `../docs/testing/evals.md`. Each `tasks/NAME/` holds `task.json`, the repository the agent works in (`repo/`), the hidden check (`check/`), a recorded solution (`replay.jsonl`) and, for the MCP task, its server (`server/`). `live-home/` is the live eval job's home: its model profiles with their prices and its network rules (spec 214, D-252). `results/` holds the hand runs before spec 214; the live eval job writes its results to the `eval-results` branch.
