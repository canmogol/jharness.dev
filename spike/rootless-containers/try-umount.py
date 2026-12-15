import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
for p in sys.argv[1:]:
    rc = libc.umount2(p.encode(), 2)  # MNT_DETACH
    print(p, "umount2 rc", rc, os.strerror(ctypes.get_errno()) if rc else "unmounted", "->", sorted(os.listdir(p)) if os.path.isdir(p) else "", flush=True)
