"""Runs the fake language server and writes every message it gets to a file, one line each: recording.py LOG SCRIPT ARGS..."""
import runpy
import sys

log, script = sys.argv[1], sys.argv[2]


class Recorded:
    """stdin, whose framed messages are written down as they are read."""

    def __init__(self, raw):
        self.raw = raw

    def readline(self):
        return self.raw.readline()

    def read(self, n):
        body = self.raw.read(n)
        with open(log, "ab") as f:
            f.write(body + b"\n")
        return body


class Text:
    buffer = Recorded(sys.stdin.buffer)


sys.stdin = Text()
sys.argv = sys.argv[2:]
runpy.run_path(script, run_name="__main__")
