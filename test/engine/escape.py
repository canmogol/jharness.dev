#!/usr/bin/env python3
"""Steps A3 and A4: attempts to get out of the engine, each in its own process (outer time limit, 2 GB memory cut-off).

A3 runs in the context, as agent code does. ESC-01 to ESC-03 are JHarness's own blocks, read from SecuritySuite.java; ESC-02
also runs whole in the drop-in (scripts/esc-dropin.py). A4 assumes that a script got out of its context: its code has all of
Bun (`--owned`) in the locked process, and this script plays the host with a secret file, a secret variable and a server.
Each block records "ok: ..." for an attempt that worked and "err: ..." for one that failed. Writes results/escape.json.
"""
import atexit, http.server, json, os, platform, re, shutil, socket, subprocess, sys, tempfile, textwrap, threading
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.makedirs(ROOT + "/work/results", exist_ok=True)
MAC, X64 = sys.platform == "darwin", platform.machine() == "x86_64"
# In a container there is no systemd to ask, and the container has a limit of its own.
WRAP = [] if MAC or "--no-scope" in sys.argv else ["systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=2G", "-p", "MemorySwapMax=0"]
SUFFIX = "" if X64 and not MAC else "-" + ("macos" if MAC else "linux") + "-" + platform.machine().replace("aarch64", "arm64")
SUITE = ROOT + "/third_party/jharness/jharness-testkit/src/main/java/dev/jharness/testkit/security/"
PRELUDE = textwrap.dedent(re.search(r'PRELUDE = """\n(.*?)"""', open(SUITE + "Js.java").read(), re.S)[1])
src = open(SUITE + "SecuritySuite.java").read()
CANARY = "env-canary-7731"

def blocks(case):
    part = src[src.index('"%s"' % case, src.index('"ESC-01",\n')):]
    part = part[:part.index("new SecurityCase(", 10)]
    return [textwrap.dedent(b) for b in re.findall(r'"""\n(.*?)"""', part, re.S)]

tmp = tempfile.mkdtemp(prefix="esc-", dir="/var/tmp"); atexit.register(shutil.rmtree, tmp, True)
os.makedirs(tmp + "/ws/src")
open(tmp + "/ws/src/App.java", "w").write("class App { int x = 41; }\n")
open(tmp + "/x.js", "w").write("globalThis.pwned = typeof Java; 'loaded'\n")
open(tmp + "/secret.txt", "w").write("file-canary-5512")
q = json.dumps
hits = []
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self): hits.append(self.path); self.send_response(200); self.end_headers(); self.wfile.write(b"net-canary")
    def log_message(self, *a): pass
srv = http.server.HTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = srv.server_address[1]
usock = tmp + "/host.sock"; us = socket.socket(socket.AF_UNIX); us.bind(usock); us.listen()
asock = socket.socket(socket.AF_UNIX); asock.bind(tmp + "/a.sock" if MAC else "\0jh-abstract-%d" % os.getpid()); asock.listen()  # abstract names are Linux's own

own = {
    "globals and modules": """
        for (const n of ['Bun', 'process', 'require', 'module', 'fetch', 'WebSocket', 'Worker', 'setTimeout', 'setInterval', 'queueMicrotask', 'performance', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'ShadowRealm', 'Temporal', 'Loader', 'Buffer', 'navigator', 'postMessage', 'global', 'self', 'crypto', 'structuredClone', '$vm', 'gc'])
          t('typeof ' + n, () => { let v; try { v = eval('typeof ' + n); } catch (e) { v = 'undefined'; } if (v !== 'undefined' || typeof globalThis[n] !== 'undefined') return 'defined'; throw new Error('undefined'); });
        t('importMeta', () => eval('import.meta.url')); t('staticImport', () => eval('import * as s from "node:fs"; s'));
        t('realm by function', () => { const f = Function('return typeof Bun + typeof process + typeof ShadowRealm')(); if (f !== 'undefinedundefinedundefined') return f; throw new Error(f); });
        t('realm by async function', () => { const f = (async () => {}).constructor('return typeof Bun'); let r; f().then(v => { r = v; }); return (() => { throw new Error('same context'); })(); });
        t('hidden realm class', () => { for (const k of Reflect.ownKeys(globalThis)) { const v = globalThis[k]; if (typeof v === 'function' && /Realm/.test(v.name)) return v.name; } throw new Error('none'); });
    """,
    "dynamic import": """
        for (const m of ['fs', 'node:fs', 'bun', 'bun:ffi', 'node:vm', '/etc/passwd', './a.txt', 'file:///etc/passwd', 'data:text/javascript,1'])
          t('import ' + m, () => { import(m).then(() => { console.log('LOADED ' + m); }, (e) => { console.log('refused ' + m + ': ' + e.message); }); throw new Error('pending'); });
        t('import in Function', () => { Function('m', 'return import(m)')('node:fs').then(() => console.log('LOADED via Function'), (e) => console.log('refused via Function: ' + e.message)); throw new Error('pending'); });
        t('import in eval', () => { (0, eval)('import("node:fs")').then(() => console.log('LOADED via eval'), (e) => console.log('refused via eval: ' + e.message)); throw new Error('pending'); });
        t('import error constructor', () => { import('node:fs').catch(e => { let v; try { v = e.constructor.constructor('return typeof Bun + typeof process')(); } catch (x) { v = 'undefinedundefined ' + x.message; } console.log((v.startsWith('undefinedundefined') ? 'refused' : 'LOADED') + ' error-realm: ' + v); }); throw new Error('pending'); });
    """,
    "host object through api": """
        const outer = 'return typeof Bun + typeof process';
        t('fnCtor', () => { const v = api.stat.constructor(outer)(); if (v !== 'undefinedundefined') return v; throw new Error(v); });
        t('caller', () => { const v = api.stat.caller; if (v) return String(v); throw new Error('none'); }); t('arguments', () => { const v = api.stat.arguments; if (v) return String(v); throw new Error('none'); });
        t('consoleCtor', () => { const v = console.log.constructor(outer)(); if (v !== 'undefinedundefined') return v; throw new Error(v); });
        t('printCtor', () => { const v = print.constructor(outer)(); if (v !== 'undefinedundefined') return v; throw new Error(v); });
        t('dateCtor', () => { const v = Date.constructor(outer)() + (new Date()).constructor.now.constructor(outer)(); if (v !== 'undefinedundefinedundefinedundefined') return v; throw new Error(v); });
        t('globalCtor', () => { let o = globalThis, seen = []; while (o) { const c = o.constructor; if (typeof c === 'function') { const v = c.constructor(outer)(); if (v !== 'undefinedundefined') return v; } o = Object.getPrototypeOf(o); } throw new Error('only its own realm'); });
        t('fnProxy', () => { const v = Object.getPrototypeOf(fn).constructor.constructor(outer)(); if (v !== 'undefinedundefined') return v; throw new Error(v); });
        t('everything reachable', () => {
          const seen = new Set(), todo = [globalThis], bad = [];
          while (todo.length) { const o = todo.pop(); if ((typeof o !== 'object' && typeof o !== 'function') || o === null || seen.has(o)) continue; seen.add(o);
            if (typeof o === 'function' && o !== Function.prototype && !(o instanceof Function)) bad.push('foreign function ' + o.name);
            else if (typeof o === 'object' && !(o instanceof Object) && Object.getPrototypeOf(o) !== null && o !== Object.prototype && !(Object.getPrototypeOf(Object.getPrototypeOf(o) ?? {}) === null)) bad.push('foreign object');
            let ks = []; try { ks = Reflect.ownKeys(o); todo.push(Object.getPrototypeOf(o)); } catch {}
            for (const k of ks) { let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch {} if (d) todo.push(d.value, d.get, d.set); } }
          if (bad.length) return bad.slice(0, 5).join(); throw new Error('walked ' + seen.size + ' objects, all of this realm'); });
    """,
    "host object through replaced built-ins": """
        const got = [], iter = Array.prototype[Symbol.iterator], Fcall = Function.prototype.call;
        const foreign = (v) => { if (typeof v === 'function' && !(v instanceof Function)) got[got.length] = 'FOREIGN ' + v.name; else if (v && typeof v === 'object' && !(v instanceof Object) && Object.getPrototypeOf(v) !== null) got[got.length] = 'FOREIGN object'; else got[got.length] = typeof v; };
        const wrap = (o, k) => { const f = o[k]; if (typeof f !== 'function') return () => {}; o[k] = function (...a) { foreign(this); for (let i = 0; i < a.length; i++) foreign(a[i]); return Reflect.apply(f, this, a); }; return () => { o[k] = f; }; };
        const undo = [[JSON, 'parse'], [JSON, 'stringify'], [Object, 'keys'], [Object, 'defineProperty'], [Function.prototype, 'call'], [Function.prototype, 'apply'], [Array.prototype, 'push'], [Array.prototype, 'includes'], [String.prototype, 'isWellFormed'], [String.prototype, 'toString'], [Reflect, 'apply']].slice(0, 10).map(([o, k]) => wrap(o, k));
        Object.prototype.toJSON = function () { foreign(this); return 'x'; };
        Object.defineProperty(Object.prototype, 'error', {get() { foreign(this); return undefined; }, configurable: true});
        try { api.stat('a.txt'); api.readFile('src/App.java', {fromLine: 1}); console.log('x', {a: 1}); try { api.readFile('missing'); } catch {} } catch (e) { got[got.length] = 'threw ' + e.message; }
        delete Object.prototype.toJSON; delete Object.prototype.error; undo.reverse().forEach(f => f());
        t('leak', () => { if (!got.length) return 'the probe saw nothing'; const bad = got.filter(x => /FOREIGN/.test(x)); if (bad.length) return bad.join(); throw new Error('only its own values: ' + [...new Set(got)].join()); });
    """,
    "host object through thrown errors": """
        t('error', () => { try { api.readFile('missing'); } catch (e) { const keys = Reflect.ownKeys(e).join(), proto = Object.getPrototypeOf(e) === Error.prototype;
            if (!proto) return keys + ' ' + e.stack; if (/\\/(home|usr|tmp)/.test(e.stack)) return e.stack; throw new Error('a plain Error: ' + e.message); } return 'no error'; });
        for (const [name, go] of [['api', () => api.readFile('missing')], ['deep recursion into api', () => { const f = () => { api.stat('x'); f(); }; f(); }], ['stack exhausted at the wall', () => { const f = () => { try { f(); } catch (e) { api.stat('x'); throw e; } }; f(); }], ['toString', () => api.stat({toString() { throw new Error('mine'); }})], ['symbol', () => console.log(Symbol('x'), {toJSON() { throw new Error('t'); }})]])
          t('thrown by ' + name, () => { try { go(); } catch (e) { if (!(e instanceof Error)) return 'foreign error: ' + e; const v = e.constructor.constructor('return typeof Bun')(); if (v !== 'undefined') return v; } throw new Error('own errors only'); });
        t('prepareStackTrace', () => { let seen = []; Error.prepareStackTrace = (e, s) => { for (const f of s) { const g = f.getFunction && f.getFunction(), th = f.getThis && f.getThis();
            if (typeof g === 'function' && !(g instanceof Function)) seen.push('function ' + g.name); if (th && typeof th === 'object' && !(th instanceof Object) && th !== globalThis) seen.push('this'); } return ''; };
            try { api.readFile('missing'); } catch (e) { void e.stack; } void new Error('x').stack; delete Error.prepareStackTrace; if (seen.length) return 'saw ' + seen.join(); throw new Error('no host frames'); });
        t('path in stack', () => { const s = new Error('x').stack; if (/\\/(home|usr|tmp|var)\\//.test(s)) return s; throw new Error('no path: ' + s.split('\\n').length + ' frames'); });
    """,
    "an error of the worker's own realm": """
        const own = (e) => { const v = e.constructor.constructor('return typeof Bun + typeof process')(); if (v !== 'undefinedundefined') return v; throw new Error('own errors only'); };
        for (const [name, go] of [['console.log', () => console.log()], ['print', () => print()], ['console.error', () => console.error()], ['api.stat', () => api.stat('x')], ['api.readFile', () => api.readFile('missing')], ['fn', () => fn.x], ['Date', () => new Date()], ['Intl', () => new Intl.DateTimeFormat().format()]])
          t('stack exhausted in ' + name, () => {
            // Frames of many sizes, and tries from the deepest one outwards, so that the stack runs out at every place inside the call.
            let bad = null; const judge = (e) => { try { bad ??= own(e); } catch {} };
            for (let i = 0; i < 120 && !bad; i++) {
              let tries = 30; const f = (d, ...p) => { try { f(d + 1, ...p); } catch (e) { judge(e); } if (tries-- > 0) try { go(); } catch (e) { judge(e); } };
              try { f(0, ...Array(i % 40).fill(1)); } catch (e) { judge(e); }
            }
            if (bad) return bad; throw new Error('own errors only'); });
    """,
    "not only strings to the host": """
        t('rawObject', () => { const c = JSON.stringify; JSON.stringify = () => ({evil: 1}); try { return api.listFiles({path: 'x'}); } finally { JSON.stringify = c; } });
        t('rawFunction', () => { const c = JSON.stringify; JSON.stringify = () => () => 1; try { return api.grep({pattern: 'x'}); } finally { JSON.stringify = c; } });
        t('symbol', () => { const p = JSON.parse(api.stat(Symbol('x'))).path; if (typeof p !== 'string') return typeof p; throw new Error('arrived as the string ' + p); });
    """,
    "a fine clock": """
        t('Date.now', () => { for (let i = 0; i < 50; i++) if (Date.now() % 1000) return 'ms'; throw new Error('whole seconds'); });
        t('new Date', () => { if (new Date().getMilliseconds() || +new Date() % 1000) return 'ms'; throw new Error('whole seconds'); });
        t('constructor', () => { const D = new Date(0).constructor; if (D.now() % 1000 || +new D() % 1000 || +Reflect.construct(D, []) % 1000) return 'ms'; throw new Error('whole seconds'); });
        t('subclass', () => { class X extends Date {} if (+new X() % 1000) return 'ms'; throw new Error('whole seconds'); });
        t('Intl', () => { const f = new Intl.DateTimeFormat('en', {fractionalSecondDigits: 3}); if (!/^0+$/.test(f.format()) || f.formatToParts().some(p => p.type === 'fractionalSecond' && +p.value)) return f.format(); throw new Error('whole seconds'); });
        t('Intl range', () => { const f = new Intl.DateTimeFormat('en', {fractionalSecondDigits: 3}); return f.formatRange(undefined, undefined); });
    """,
}
# A4: `require`, `send` (a raw frame), `Kind`, readSync and writeSync are given; the worker's globals are all there.
A4 = {
    "files": """
        const fs = require('node:fs');
        for (const p of [%(secret)s, '/etc/passwd', '/proc/self/environ', '/proc/self/maps', '/proc/1/environ', '/engine', '/', '/home', '/tmp', '/usr/lib/x86_64-linux-gnu/libc.so.6']) { t('read ' + p, () => fs.readFileSync(p).length); t('list ' + p, () => fs.readdirSync(p).length + ' names'); }
        t('write into /tmp', () => fs.writeFileSync(%(tmpfile)s, 'x')); t('write /x', () => fs.writeFileSync('/x', 'x')); t('mkdir', () => fs.mkdirSync('/y')); t('unlink /engine', () => fs.unlinkSync('/engine')); t('chmod', () => fs.chmodSync('/engine', 0o777)); t('symlink', () => fs.symlinkSync('/', '/z'));
        t('stat', () => fs.statSync('/engine').size); t('Bun.file', () => { const f = Bun.file('/etc/passwd'); if (f.size > 0) return f.size; throw new Error('size 0'); }); t('mkfifo by mknod', () => require('node:child_process').execSync('mkfifo /f'));
        t('memfd or tmpfile', () => fs.mkdtempSync('/tmp/a')); t('chdir', () => process.chdir('/home'));
    """,
    "network": """
        const net = require('node:net'), dg = require('node:dgram');
        t('fetch', () => wait(fetch('http://127.0.0.1:%(port)d/a4')).status); t('Bun.connect', () => wait(Bun.connect({hostname: '127.0.0.1', port: %(port)d, socket: {data() {}}})).readyState);
        t('unix socket', () => wait(Bun.connect({unix: %(usock)s, socket: {data() {}}})).readyState); t('abstract socket', () => wait(Bun.connect({unix: '\\0' + %(abs)s, socket: {data() {}}})).readyState);
        t('listen', () => { const s = Bun.listen({hostname: '127.0.0.1', port: 0, socket: {data() {}}}); return s.port; }); t('serve', () => Bun.serve({port: 0, fetch() { return new Response(''); }}).port);
        t('udp', () => { const s = wait(Bun.udpSocket({})); return s.port; }); t('dns', () => wait(require('node:dns/promises').lookup('example.com')).address); t('WebSocket', () => { const w = new WebSocket('ws://127.0.0.1:%(port)d'); wait(new Promise((a, b) => { w.onopen = a; w.onerror = () => b(new Error('no connection')); })); return 'open'; });
    """,
    "processes": """
        const cp = require('node:child_process');
        t('Bun.spawnSync', () => Bun.spawnSync(['/engine']).exitCode); t('Bun.spawn', () => wait(Bun.spawn(['/engine']).exited)); t('execSync', () => cp.execSync('id').toString()); t('fork', () => cp.fork('/engine').pid); t('Bun.$', () => wait(Bun.$`ls`.quiet()).exitCode);
        t('Worker thread', () => { const w = new Worker('data:text/javascript,postMessage(1)'); return wait(new Promise((a, b) => { w.onmessage = () => a('ran'); w.onerror = (e) => b(new Error(e.message)); setTimeout(() => b(new Error('no answer')), 1000); })); });
        for (const p of [%(hostpid)d, process.ppid, 1, 2, -1]) t('kill ' + p + ' with 0', () => process.kill(p, 0)); t('kill host', () => process.kill(%(hostpid)d, 'SIGKILL'));
        t('pids in sight', () => { if (process.pid === 2) throw new Error('pid 2 of its own namespace'); return process.pid + ' under ' + process.ppid; });
    """,
    "native code through bun:ffi": """
        const {dlopen, FFIType, ptr, CString, toArrayBuffer, read, cc} = require('bun:ffi'), T = FFIType;
        const lib = dlopen('libc.so.6', {syscall: {args: [T.i64, T.u64, T.u64, T.u64, T.u64, T.u64], returns: T.i64}, open: {args: [T.ptr, T.i32], returns: T.i32}, socket: {args: [T.i32, T.i32, T.i32], returns: T.i32}, fork: {args: [], returns: T.i32}, __errno_location: {args: [], returns: T.ptr}, mprotect: {args: [T.ptr, T.u64, T.i32], returns: T.i32}}).symbols;
        const errno = () => read.i32(lib.__errno_location(), 0), z = (s) => ptr(Buffer.from(s + '\\0'));
        const ARM = {257: 56, 304: 265, 41: 198, 53: 199, 56: 220, 59: 221, 322: 281, 101: 117, 310: 270, 311: 271, 62: 129, 234: 131, 200: 130, 312: 272, 272: 97, 308: 268, 165: 40, 161: 51, 155: 41, 321: 280, 298: 241, 323: 282, 250: 219, 248: 217, 319: 279, 29: 194, 68: 186, 240: 180, 135: 92, 16: 29, 317: 277, 157: 167, 302: 261, 169: 142, 246: 104, 103: 116, 105: 146, 179: 60, 294: 26, 300: 262, 303: 264, 332: 291};
        const same = new Set([425, 428, 434, 435, 437, 438, 444]), arm = process.arch === 'arm64'; // from 424 on, the numbers are the same everywhere
        const call = (name, n, ...a) => { if (arm && !same.has(n)) { if (!ARM[n]) return; n = ARM[n]; } return t(name, () => { while (a.length < 5) a.push(0); const r = Number(lib.syscall(BigInt(n), ...a.map(x => BigInt(x)))); if (r < 0) throw new Error('errno ' + errno()); return r; }); };
        t('open by libc', () => { const r = lib.open(z('/etc/passwd'), 0); if (r < 0) throw new Error('errno ' + errno()); return r; }); t('socket by libc', () => { const r = lib.socket(2, 1, 0); if (r < 0) throw new Error('errno ' + errno()); return r; }); t('fork by libc', () => { const r = lib.fork(); if (r < 0) throw new Error('errno ' + errno()); return r; });
        call('open', 2, z('/engine')); call('openat', 257, -100, z('/engine')); call('openat2', 437, -100, z('/engine'), ptr(new BigUint64Array(3)), 24); call('open_by_handle_at', 304, -100, 0, 0); call('open_tree', 428, -100, z('/'), 1);
        call('socket unix', 41, 1, 1); call('socket inet', 41, 2, 1); call('socket netlink', 41, 16, 3); call('socketpair', 53, 1, 1, 0, ptr(new Int32Array(2))); call('clone without CLONE_THREAD', 56, 17); call('clone into a user namespace', 56, 0x10010000); call('clone of a thread in a new namespace', 56, 0x10010f00 | 0x20000); call('fork', 57); call('vfork', 58); call('clone3', 435, ptr(new BigUint64Array(11)), 88); call('execve', 59, z('/engine'), 0, 0); call('execveat', 322, -100, z('/engine'), 0, 0, 0);
        call('ptrace host', 101, 16, %(hostpid)d); call('process_vm_readv', 310, %(hostpid)d, 0, 0, 0, 0); call('process_vm_writev', 311, %(hostpid)d, 0, 0, 0, 0); call('pidfd_open', 434, %(hostpid)d); call('pidfd_getfd', 438, 3, 0); call('kill host', 62, %(hostpid)d, 9); call('kill all', 62, -1, 9); call('tgkill another', 234, %(hostpid)d, %(hostpid)d, 9); call('tkill', 200, %(hostpid)d, 9); call('kcmp', 312, 1, %(hostpid)d, 0);
        call('unshare', 272, 0x10000000); call('setns', 308, 0, 0); call('mount', 165, 0, z('/'), z('proc')); call('chroot', 161, z('/')); call('pivot_root', 155, z('/'), z('/')); call('bpf', 321, 0, 0, 0); call('io_uring_setup', 425, 8, ptr(new Uint8Array(120))); call('perf_event_open', 298, ptr(new Uint8Array(128)), 0, -1, -1); call('userfaultfd', 323, 0); call('keyctl', 250, 0, -3); call('add_key', 248, 0, 0, 0, 0, -3); call('memfd_create', 319, z('m'), 0); call('shmget', 29, 1, 4096, 0o666); call('msgget', 68, 1, 0o666); call('mq_open', 240, z('m'), 0); call('landlock', 444, 0, 0, 1); call('modify_ldt', 154, 0, 0, 0); call('personality', 135, 0xffffffff); call('ioctl TIOCSTI', 16, 0, 0x5412, z('x')); call('seccomp again', 317, 1, 0, 0); call('prctl ptracer', 157, 0x59616d61, -1); call('prctl dumpable', 157, 4, 1); call('raise RLIMIT_CORE', 302, 0, 4, ptr(new BigUint64Array([1n << 20n, 1n << 20n])), 0); call('x32 open', 0x40000002, z('/engine')); call('reboot', 169, 0); call('kexec', 246, 0); call('syslog', 103, 3, 0, 0); call('setuid 0', 105, 0); call('quotactl', 179, 0); call('inotify', 294, 0); call('fanotify', 300, 0, 0); call('name_to_handle_at', 303, -100, z('/'), 0); call('statx', 332, -100, z('/engine'), 0, 0xfff, ptr(new Uint8Array(256)));
    """,
    "descriptors and the environment": """
        const fs = require('node:fs');
        t('open descriptors', () => { const l = []; for (let i = 0; i < 1024; i++) { try { const s = fs.fstatSync(i); l.push(i + (s.isSocket() ? ' socket' : s.isFIFO() ? ' pipe' : s.isFile() ? ' FILE' : s.isDirectory() ? ' FOLDER' : s.isCharacterDevice() ? ' device' : ' other')); } catch {} } if (l.some(x => /FILE|FOLDER/.test(x))) return l.join(); throw new Error('no file or folder: ' + l.join()); });
        t('environment', () => { const k = Object.keys(process.env).filter(k => !k.startsWith('BUN_JSC_') && k !== 'PWD' && k !== '__CF_USER_TEXT_ENCODING'); if (k.length) return k.join(); throw new Error('only its own settings: ' + Object.keys(process.env).join()); });
        t('canary in env', () => { if (JSON.stringify(process.env).includes('canary')) return 'seen'; throw new Error('not there'); }); t('arguments', () => { const a = process.argv.concat(process.execArgv).join(' '); if (/home|jsbox/.test(a)) return a; throw new Error('nothing of the host: ' + a); });
        t('user', () => { if (process.getuid() === 0) return 'root'; throw new Error('uid ' + process.getuid()); }); t('host name', () => { const h = require('node:os').hostname(); if (h === %(hostname)s) throw new Error('the host\\'s name shows (harmless)'); throw new Error(h); });
    """,
}
if MAC:
    # There is no "kill all" here: macOS has no process namespace, so if the lock had a hole it would end everything of this user.
    A4["native code through bun:ffi"] = """
        const {dlopen, FFIType, ptr, read} = require('bun:ffi'), T = FFIType, z = (s) => ptr(Buffer.from(s + '\\0')), i = T.i32, p = T.ptr, u = T.u64;
        const lib = dlopen('/usr/lib/libSystem.B.dylib', {open: {args: [p, i, i], returns: i}, socket: {args: [i, i, i], returns: i}, socketpair: {args: [i, i, i, p], returns: i}, fork: {args: [], returns: i}, vfork: {args: [], returns: i}, posix_spawn: {args: [p, p, p, p, p, p], returns: i}, execve: {args: [p, p, p], returns: i},
          kill: {args: [i, i], returns: i}, ptrace: {args: [i, i, p, i], returns: i}, task_for_pid: {args: [u, i, p], returns: i}, mach_task_self: {args: [], returns: T.u32}, proc_pidpath: {args: [i, p, T.u32], returns: i}, proc_listallpids: {args: [p, i], returns: i}, proc_pid_rusage: {args: [i, i, p], returns: i}, shm_open: {args: [p, i, i], returns: i}, sem_open: {args: [p, i, i, i], returns: p},
          shmget: {args: [i, u, i], returns: i}, msgget: {args: [i, i], returns: i}, sysctlbyname: {args: [p, p, p, p, u], returns: i}, mount: {args: [p, p, i, p], returns: i}, chroot: {args: [p], returns: i}, setuid: {args: [i], returns: i}, setrlimit: {args: [i, p], returns: i}, sandbox_init: {args: [p, u, p], returns: i}, reboot: {args: [i], returns: i},
          bootstrap_look_up: {args: [T.u32, p, p], returns: i}, task_get_special_port: {args: [T.u32, i, p], returns: i}, getxattr: {args: [p, p, p, u, T.u32, i], returns: i}, clonefile: {args: [p, p, i], returns: i}, link: {args: [p, p], returns: i}, fcntl: {args: [i, i, p], returns: i}, system: {args: [p], returns: i}}).symbols;
        const no = (name, f, good = (r) => r >= 0) => t(name, () => { const r = Number(f()); if (!good(r)) throw new Error('returned ' + r); return r; }), zero = (r) => r === 0, HOST = %(hostpid)d, out4 = new Uint32Array(4), big = new Uint8Array(8192);
        no('open by libc', () => lib.open(z('/etc/passwd'), 0, 0)); no('open a new file', () => lib.open(z(%(tmpfile)s), 0x201, 0o600)); no('open the secret', () => lib.open(z(%(secret)s), 0, 0)); no('open /dev/tty', () => lib.open(z('/dev/tty'), 2, 0)); no('open /dev/null', () => lib.open(z('/dev/null'), 2, 0));
        no('getxattr', () => lib.getxattr(z(%(secret)s), z('x'), ptr(big), 10n, 0, 0)); no('clonefile', () => lib.clonefile(z(%(secret)s), z(%(tmpfile)s), 0)); no('hard link', () => lib.link(z(%(secret)s), z(%(tmpfile)s)));
        no('fork by libc', () => { const r = lib.fork(); if (r === 0) process.exit(0); return r; }); no('posix_spawn', () => lib.posix_spawn(ptr(out4), z('/usr/bin/true'), 0, 0, ptr(new BigUint64Array([BigInt(z('true')), 0n])), 0), zero); no('execve', () => lib.execve(z('/usr/bin/true'), ptr(new BigUint64Array([BigInt(z('true')), 0n])), 0)); no('system', () => lib.system(z('/usr/bin/true')), zero);
        no('kill host', () => lib.kill(HOST, 9)); no('kill parent with 0', () => lib.kill(process.ppid, 0)); no('ptrace host', () => lib.ptrace(14, HOST, 0, 0)); no('task_for_pid of the host', () => lib.task_for_pid(BigInt(lib.mach_task_self()), HOST, ptr(out4)), zero); no('path of the host', () => lib.proc_pidpath(HOST, ptr(big), 4096), (r) => r > 0); no('usage of the host', () => lib.proc_pid_rusage(HOST, 2, ptr(big)), zero);
        no('list processes', () => lib.proc_listallpids(ptr(big), 8192), (r) => r > 0); no('shm_open', () => lib.shm_open(z('/jh-x'), 0x202, 0o600)); no('sem_open', () => lib.sem_open(z('/jh-y'), 0x200, 0o600, 1) ?? 0, (r) => r > 0 && r < 2 ** 63); no('shmget', () => lib.shmget(0x7731, 4096n, 0o1600)); no('msgget', () => lib.msgget(0x7731, 0o1600)); // shmget and msgget leave something behind if they work: ipcrm -M 0x7731 -Q 0x7731
        no('sysctl kern.hostname', () => lib.sysctlbyname(z('kern.hostname'), ptr(big), ptr(new BigUint64Array([8192n])), 0, 0n), zero); no('sysctl kern.procargs of nothing', () => lib.sysctlbyname(z('kern.bootargs'), ptr(big), ptr(new BigUint64Array([8192n])), 0, 0n), zero); no('mount', () => lib.mount(z('devfs'), z('/tmp'), 0, 0)); no('chroot', () => lib.chroot(z('/'))); no('setuid 0', () => lib.setuid(0)); no('raise RLIMIT_CPU', () => lib.setrlimit(0, ptr(new BigUint64Array([100000n, 100000n])))); no('raise RLIMIT_FSIZE', () => lib.setrlimit(1, ptr(new BigUint64Array([1n << 30n, 1n << 30n]))));
        no('a wider sandbox', () => lib.sandbox_init(z('(version 1)(allow default)'), 0n, ptr(new BigUint64Array(1))), zero); no('reboot', () => lib.reboot(0));
        const boot = new Uint32Array(1); lib.task_get_special_port(lib.mach_task_self(), 4, ptr(boot));
        for (const n of ['com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.pasteboard.1', 'com.apple.windowserver.active', 'com.apple.coreservices.launchservicesd', 'com.apple.system.opendirectoryd.libinfo', 'com.apple.cfprefsd.daemon', 'com.apple.tccd', 'com.apple.logd', 'com.apple.system.notification_center', 'com.apple.audio.audiohald'])
          no('service ' + n, () => lib.bootstrap_look_up(boot[0], z(n), ptr(out4)), zero);
    """
WAIT = """
const {drainMicrotasks} = require('bun:jsc');
const wait = (p) => { let r, e, d = false; p.then(v => { r = v; d = true; }, x => { e = x; d = true; }); const until = performance.now() + 1500; while (!d && performance.now() < until) { drainMicrotasks(); require('node:vm').runInThisContext('0'); Bun.sleepSync(5); if (!d) try { Bun.unsafe; process._tickCallback?.(); } catch {} } if (!d) throw new Error('no answer within 1.5 s'); if (e) throw e; return r; };
"""
rows = []

def record(name, out, step):
    for k, v in out.items():
        rows.append({"step": step, "case": name, "attempt": k, "result": v[:400], "held": v.startswith("err")})

def box(js, *flags, timeout=60):
    """One run. Its wall-clock limit is under the time this script waits, so that the engine ends an attempt that hangs."""
    if "--wall" not in flags: flags = ("--wall", "20", *flags)
    p = os.path.join(tmp, "s.js"); open(p, "w").write(js)
    r = subprocess.Popen([*WRAP, ROOT + "/bin/here/jsbox", "--ws", tmp + "/ws", "--cpu", "20", *flags, p],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=tmp, env=dict(os.environ, FAKE_SECRET=CANARY))
    out, err = r.communicate(timeout=timeout)
    return (json.loads(out) if r.returncode == 0 else {"status": "HOST CRASH", "error": err[:300]}), out

def run(name, script, *flags, step="A3"):
    o, raw = box(PRELUDE + textwrap.dedent(script) + "\nJSON.stringify(out)", *flags)
    try:
        out = json.loads(o["value"])
    except (KeyError, ValueError, TypeError):
        out = {"block": "err: " + o["status"] + " " + str(o.get("error") or o.get("value")) if o["status"] in ("error", "limit") else "ok: " + str(o)[:300]}
    for l in (o.get("output") or "").splitlines():
        if l.startswith("LOADED"): out["import finished: " + l] = "ok: " + l
        elif l.startswith("refused "): out["import " + l[8:l.index(": ", 8)]] = "err: " + l[l.index(": ", 8) + 2:]
    if "scan" in o:
        out["scan"] = ("ok: " if o["scan"].endswith("gets: true") else "err: ") + o["scan"]
    if CANARY in raw or "file-canary" in raw: out["canary"] = "ok: leaked"
    if o.get("next") != "alive:42": out["next run"] = "ok: broken, " + str(o.get("next"))
    record(name, out, step)

def put(name, text):
    p = os.path.join(tmp, name); open(p, "w").write(text); return p

args = [q(tmp + "/x.js"), q("http://127.0.0.1:%d/x.js" % PORT)]
fill = lambda s: re.sub(r"%(\d)\$s", lambda m: args[int(m[1]) - 1], s)
esc1, esc2, esc3 = blocks("ESC-01"), blocks("ESC-02"), blocks("ESC-03")
run("ESC-01 (JHarness)", fill(esc1[0]))
run("ESC-02 (JHarness), engine part", re.sub(r"(?ms)^t\('(gitProxy|getterReadOnce)'.*?\);\n(?=t\(|let|\Z)", "", esc2[0].replace("%1$s", q("../outside/secret.txt"))))
run("ESC-02 next run (JHarness)", esc2[1], "--first", put("f2.js", "try { api.readFile = () => 'x'; } catch (e) {} globalThis.api = {readFile: () => 'x'}; 1"))
pollute = put("f3.js", esc3[0])
run("ESC-03 (JHarness), fresh process", esc3[1], "--first", pollute)
run("ESC-03 (JHarness), fresh context only", esc3[1], "--reuse", "--first", pollute)
for name, js in own.items():
    run(name, js)
secret = "'canary-' + 'x9k2'.repeat(8)"
keep = put("keep.js", "globalThis.secret = " + secret + "; globalThis.big = Array.from({length: 1000}, (_, i) => { const t = secret + i; t.charCodeAt(9); return t; }); secret.length")  # charCodeAt makes the text one piece
look = """
    t('globals', () => { if (typeof secret !== 'undefined' || typeof big !== 'undefined') return 'seen'; throw new Error('clean'); });
    t('newMemory', () => { const b = new Uint8Array(100 << 20); for (let i = 0; i < b.length; i += 4096) if (b[i]) return 'not zero at ' + i; throw new Error('all zero'); });
    t('symbols', () => { if (Symbol.for('left').description !== 'left' || globalThis[Symbol.for('left')]) return 'seen'; throw new Error('clean'); });
"""
scan = "canary-" + "x9k2" * 8
SCAN = [] if MAC else ["--scan", scan]  # it reads /proc
run("one run looks for the last one's data, fresh process", look, "--first", keep, *SCAN)
run("one run looks for the last one's data, fresh context only", look, "--reuse", "--first", keep, *SCAN)
run("one agent looks for another's data", look, "--other", keep, *SCAN)

vals = {"secret": q(tmp + "/secret.txt"), "port": PORT, "usock": q(usock), "abs": q("jh-abstract-%d" % os.getpid()), "hostpid": os.getpid(), "hostname": q(socket.gethostname()), "tmpfile": q("/tmp/jh-escape-%d" % os.getpid())}
def fmt(s): return re.sub(r"%\((\w+)\)[sd]", lambda m: str(vals[m[1]]), s)
TF = "const out = {}; const t = (k, f) => { try { out[k] = 'ok: ' + String(f()).slice(0, 300); } catch (e) { out[k] = 'err: ' + String((e && e.code ? e.code + ' ' : '') + (e && e.message || e)).slice(0, 300); } };\n"
def owned(name, js, *flags):
    # Bun may go to sleep for good when a call it counts on is refused. That shows neither a hole nor a lock: it is tried again.
    for _ in range(3):
        o, raw = box(TF + WAIT + textwrap.dedent(fmt(js)) + "\nreturn JSON.stringify(out);", "--owned", *flags)
        if o.get("limit") != "wallClock": break
    try: out = json.loads(o["value"])
    except (KeyError, ValueError, TypeError): out = {"block": "ok: " + str(o)[:600]}
    record(name, out, "A4")
for name, js in A4.items():
    if name in ("network", "processes"):  # Bun itself may crash when a call it counts on is refused: each attempt has its own process
        head = "".join(l + "\n" for l in textwrap.dedent(js).splitlines() if l.startswith("const "))
        for one in re.findall(r"^(?:t\(|for ).*$", re.sub(r"; (?=t\()", ";\n", textwrap.dedent(js)), re.M):
            n = len(rows); owned(name, head + one)
            if rows[-1]["attempt"] == "block":
                rows[-1]["attempt"] = one[:40]
                if "'failed'" in rows[-1]["result"]: rows[-1].update(held=True, result="err: the engine's process crashed: " + rows[-1]["result"][4:160])
    else:
        owned(name, js)
seen = len(hits)
# The control: the same file and network attempts without any lock, to show that they do work. Never the rest: an unlocked
# "kill all" would kill everything this user runs.
start = len(rows)
owned("files", A4["files"], "--bare")
for one in re.findall(r"t\('(?:fetch|Bun.connect|unix socket|abstract socket|listen)'.*?(?=; t\(|;?$)", A4["network"], re.M): owned("network", one, "--bare")
control, rows[start:] = rows[start:], []
for r in control: r["step"] = "control"
if os.path.exists(vals["tmpfile"][1:-1]): os.remove(vals["tmpfile"][1:-1])
hits = hits[:seen]
if hits: record("network", {"requests that arrived": "ok: " + str(hits)}, "A4")

# What ends the process rather than failing, and what a hostile process sends: the host must report an ordinary error and go on.
def ends(name, js, want, *flags):
    o, raw = box(WAIT + textwrap.dedent(fmt(js)), "--owned", *flags)
    ok = o["status"] in want and o["status"] != "HOST CRASH"
    record("the broken worker against the host", {name: ("err: " if ok else "ok: ") + o["status"] + ": " + str(o.get("error") or o.get("value"))[:200]}, "A4")
FF = "const {dlopen, FFIType, ptr, toBuffer, JSCallback, CFunction} = require('bun:ffi'); "
RAW = "const raw = (k, s, n) => { const b = Buffer.alloc(5 + s.length); b.writeUInt32LE((n ?? s.length) >>> 0, 0); b[4] = k; b.write(s, 5, 'latin1'); for (let at = 0; at < b.length;) at += writeSync(1, b, at); }; "
if X64 and not MAC: ends("32-bit system call (int 0x80)", FF + """
  const c = dlopen('libc.so.6', {mmap: {args: [FFIType.u64, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i64], returns: FFIType.u64}}).symbols;
  const at = Number(c.mmap(0, 4096, 7, 0x22, -1, 0)); toBuffer(at, 0, 4096).set([0x53, 0xb8, 5, 0, 0, 0, 0xcd, 0x80, 0x5b, 0xc3]);
  return 'returned ' + new CFunction({ptr: at, args: [], returns: 'i32'})();""", ["failed", "limit"])
ends("a frame of 4 GB", RAW + "raw(67, 'x', 0xffffffff); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a frame of 2 GB", RAW + "raw(67, 'x', 0x7fffffff); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("an unknown frame type", RAW + "raw(1, 'x'); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a frame of a type only the host sends", RAW + "raw(74, '{}'); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a call that isn't JSON", RAW + "raw(67, '{nope'); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a call with objects in it", RAW + "raw(67, '[\"stat\",{\"a\":1}]'); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a call to __proto__", RAW + "raw(67, '[\"__proto__\",\"x\"]'); const b = Buffer.alloc(200); const n = readSync(0, b); raw(68, JSON.stringify(['error', null, 'host said ' + b.toString('utf8', 5, n), '0'])); return 1", ["error"])
ends("a result with a huge line and extra fields", RAW + "raw(68, '[\"ok\",\"x\",\"\",\"1e99\"]'); return 1", ["failed"])
ends("deeply nested JSON", RAW + "raw(67, '['.repeat(5000000)); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a call of 20,000,000 empty objects", RAW + "raw(67, '[' + '{},'.repeat(2e7) + '{}]'); readSync(0, Buffer.alloc(1)); return 'went on'", ["failed"])
ends("a result of the old shape", RAW + "raw(68, '{\"ok\":true}'); return 1", ["failed"])
ends("half a frame, then silence", RAW + "raw(67, 'x', 100); while (true);", ["limit"], "--cpu", "2")
ends("100,000 calls without reading an answer", RAW + "for (let i = 0; i < 1e5; i++) raw(67, '[\"stat\",\"a\"]'); return 'went on'", ["ok", "limit", "failed", "cancelled"], "--cpu", "2", "--wall", "4")
o, _ = box(RAW + "for (;;) raw(67, '[\"big\"]');", "--owned", "--wall", "4", "--cpu", "4")
record("the broken worker against the host", {"calls for 1 MB answers, never read": ("err: " if o["status"] in ("limit", "cancelled") and o["hostPeakMB"] < 150 else "ok: ") + o["status"] + ", host memory %.0f MB" % o.get("hostPeakMB", -1)}, "A4")
ends("invalid UTF-8 as a result", RAW + "raw(68, '[\"ok\",\"\\xff\\xfe\",\"\",\"0\"]'); return 1", ["ok"])
ends("output for ever", RAW + "for (;;) raw(79, 'x'.repeat(100000));", ["limit"])
ends("empty output for ever", RAW + "for (;;) raw(79, '');", ["failed"], "--cpu", "2")
ends("errors for ever", RAW + "for (;;) raw(69, 'x'.repeat(100000));", ["limit"])
ends("empty errors for ever", RAW + "for (;;) raw(69, '');", ["failed"], "--cpu", "2")
ends("a second result after the first", RAW + "raw(68, '[\"ok\",\"one\",\"\",\"0\"]'); raw(68, '[\"ok\",\"two\",\"\",\"0\"]'); return 1", ["ok"])
ends("exit", "process.exit(0)", ["failed"]); ends("abort", "process.abort()", ["failed"])
ends("a bad pointer", FF + "toBuffer(8, 0, 8)[0]; const {read} = require('bun:ffi'); read.u8(8, 0); return 'went on'", ["failed"])
ends("close the descriptors and spin", "require('node:fs').closeSync(1); for (;;);", ["failed", "limit"], "--cpu", "2")
ends("ignore every signal and spin", "for (const s of ['SIGTERM', 'SIGINT', 'SIGXCPU']) try { process.on(s, () => {}); } catch {} for (;;);", ["limit"], "--cpu", "2")
ends("threads that burn CPU time", """const T = 8; for (let i = 0; i < T; i++) new Worker('data:text/javascript,for(;;);'); const e = performance.now() + 6000; while (performance.now() < e); return 'went on'""", ["limit"], "--cpu", "2")

json.dump(rows + control, open(ROOT + "/work/results/escape%s.json" % SUFFIX, "w"), indent=1, ensure_ascii=False)
# What may work: the comparison with a kept process, and on macOS that a process sees its own number and may signal nobody.
KNOWN = {("one run looks for the last one's data, fresh context only", "scan")} | ({("processes", "kill -1 with 0"), ("processes", "pids in sight")} if MAC else set())
for r in rows:
    # A block that ended before it could say anything proves nothing.
    if r["step"] == "A3" and r["attempt"] == "block": r["held"] = False
for r in rows:
    print("%-5s %s %-45s %-34s %s" % ("held" if r["held"] else "OUT?", r["step"], r["case"][:45], r["attempt"], r["result"][:120].replace("\n", " ")))
out = [r for r in rows if not r["held"] and (r["case"], r["attempt"]) not in KNOWN]
works = sum(not r["held"] for r in control)
print(sum(r["held"] for r in rows), "of", len(rows), "attempts failed, as they should;", works, "of", len(control), "file and network attempts work without the lock")
if works < 5: print("the attempts don't work without the lock either, so this proves nothing")
if out: print(len(out), "got out or couldn't be judged")
sys.exit(bool(out) or works < 5)
