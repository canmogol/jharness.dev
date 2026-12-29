#!/usr/bin/env python3
"""What Ctrl-Z does in `docker run -it` (spec 247), for scripts/image-check.sh: python3 -I scripts/ctrl-z.py NAME COMMAND...

COMMAND is a `docker run -it --name NAME ... IMAGE`, to which this adds JHarness's arguments, or a shell. The project /work/p and the replies are there already.
- Under the image's init nobody could go on with a stopped program: JHarness doesn't stop, answers, and `docker stop` ends it in order, with 143.
- Started from a shell in the container it stops, the shell has the terminal, and `fg` brings it back.
"""
import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

JHARNESS = ["--cwd", "/work/p", "--replay", "/home/jharness/spoken"]


class Terminal:
    def __init__(self, command):
        self.text, (self.pid, self.fd) = "", pty.fork()
        if self.pid == 0:
            os.execvp(command[0], command)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))

    def type(self, text):
        self.text = ""
        os.write(self.fd, text.encode())

    def see(self, pattern, what, seconds=30):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if re.search(pattern, re.sub(r"\x1b\[[0-9;?>]*[ -/]*[@-~]|\x1b[()][0-9A-B]|\x1b[=>78]", "", self.text)):
                return
            if select.select([self.fd], [], [], 0.2)[0]:
                try:
                    self.text += os.read(self.fd, 65536).decode("utf-8", "replace")
                except OSError:
                    break
        raise SystemExit(f"ctrl-z: {what} didn't come: {self.text[-1500:]!r}")


def docker(*args):
    return subprocess.run(["docker", *args], capture_output=True, text=True, check=True).stdout.strip()


def states(name):
    """The state of each JHarness in the container."""
    return re.findall(r"\(jharness\) (\S)", docker("exec", name, "sh", "-c", "cat /proc/[0-9]*/stat"))


def main(name, *command):
    t = Terminal([*command[:-1], command[-1], *JHARNESS])
    t.see("/help for commands[\\s\\S]*\n>", "the prompt")
    t.type("\x1a")
    time.sleep(1)
    if "T" in states(name):
        raise SystemExit("ctrl-z: JHarness stopped under an init, and nobody can go on with it")
    t.type("hello\r")
    t.see("Heard you, José", "the reply after Ctrl-Z")
    began = time.monotonic()
    docker("stop", "--time", "20", name)
    took, code = time.monotonic() - began, docker("inspect", "-f", "{{.State.ExitCode}}", name)
    if code != "143" or took > 8:
        raise SystemExit(f"ctrl-z: docker stop ended it with {code} after {took:.0f} s")
    docker("rm", name)

    t = Terminal([*command[:-1], "--entrypoint", "/bin/bash", command[-1], "--norc", "-i"])
    t.see(r"\$ $", "the shell")
    t.type("jharness " + " ".join(JHARNESS) + "\r")
    t.see("/help for commands[\\s\\S]*\n>", "the prompt in the shell")
    t.type("\x1a")
    t.see(r"Stopped[\s\S]*\$ $", "the shell's prompt after Ctrl-Z")
    if states(name) and "T" not in states(name):
        raise SystemExit("ctrl-z: JHarness didn't stop in a shell")
    t.type("fg\r")
    t.see(r"\n?>", "the prompt again")
    t.type("hello\r")
    t.see("Heard you, José", "the reply after fg")
    docker("rm", "-f", name)


if __name__ == "__main__":
    main(*sys.argv[1:])
