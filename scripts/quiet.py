#!/usr/bin/env python3
"""Waits until the machine is quiet, since others work on it too: under 8% of all cores busy for 5 s. Gives up after 15 minutes and says so."""
import os, sys, time
def busy():
    f = [int(x) for x in open("/proc/stat").readline().split()[1:]]; return sum(f) - f[3] - f[4], sum(f)
end = time.time() + float(sys.argv[1] if len(sys.argv) > 1 else 900)
while True:
    a = busy(); time.sleep(5); b = busy(); p = 100 * (b[0] - a[0]) / (b[1] - a[1])
    if p < 8 or time.time() > end:
        print("machine %.0f%% busy, load %.2f%s" % (p, os.getloadavg()[0], "" if p < 8 else ", NOT QUIET")); break
