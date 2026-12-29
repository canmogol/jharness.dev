// Runs inside the agent's context, before any agent code. `raw(text)` is a function of the worker's own realm: it
// stays in closures here and no agent code ever holds it, nor an error it threw. Strict code gives no caller, no arguments.
(function (rawOutside, printOutside, printErrOutside, shimText, fnText) {
  'use strict';
  const G = globalThis, {defineProperty, getOwnPropertyNames, getOwnPropertyDescriptor} = Object, {construct, apply} = Reflect;
  const Str = String, Err = Error, parse = JSON.parse, stringify = JSON.stringify, floor = Math.floor, whole = Number.isSafeInteger, evil = G.eval;
  // An error thrown out there, as when the stack runs out in it, leads to all of Bun: only one of this realm's own may get in.
  const inside = (f) => (text) => { try { return f(text); } catch { throw new RangeError('Maximum call stack size exceeded.'); } };
  const raw = inside(rawOutside), print = inside(printOutside), printErr = inside(printErrOutside);
  const isErr = Err.isError ?? ((v) => v instanceof Err);

  // What JHarness's engine doesn't offer. ShadowRealm matters most: in Bun a new realm has all of Bun in it.
  for (const k of ['ShadowRealm', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'Temporal', 'performance', 'Loader', '$vm']) delete G[k];

  // A stack hook would be handed functions of the worker's own realm.
  defineProperty(Err, 'prepareStackTrace', {value: undefined, writable: false, configurable: false});

  // Date is as coarse as JHarness's: whole seconds.
  const D = Date, now = D.now, coarse = () => floor(now() / 1000) * 1000;
  const Coarse = new Proxy(D, {
    construct: (t, a, n) => construct(t, a.length ? a : [coarse()], n),
    apply: () => new D(coarse()).toString(),
  });
  defineProperty(D, 'now', {value: {now() { return coarse(); }}.now, writable: true, configurable: true});
  defineProperty(D.prototype, 'constructor', {value: Coarse, writable: true, configurable: true});
  G.Date = Coarse;
  const DTF = Intl.DateTimeFormat.prototype, format = getOwnPropertyDescriptor(DTF, 'format').get, toParts = DTF.formatToParts;
  defineProperty(DTF, 'format', {get() { const f = apply(format, this, []); return (d) => f(d === undefined ? coarse() : d); }, configurable: true});
  DTF.formatToParts = {formatToParts(d) { return apply(toParts, this, [d === undefined ? coarse() : d]); }}.formatToParts;

  const show = (v) => {
    if (typeof v === 'object' && v !== null && !isErr(v)) {
      try { const j = stringify(v); if (typeof j === 'string') return j; } catch { /* no JSON: as text */ }
    }
    return Str(v);
  };
  const line = (a) => { let s = ''; for (let i = 0; i < a.length; i++) s += (i ? ' ' : '') + show(a[i]); return s + '\n'; };
  const log = (...a) => { print(line(a)); }, error = (...a) => { printErr(line(a)); };
  const console = {};
  for (const k of ['log', 'info', 'debug', 'trace', 'dir']) console[k] = {f: (...a) => log(...a)}.f;
  for (const k of ['warn', 'error']) console[k] = {f: (...a) => error(...a)}.f;
  G.console = console;
  G.print = (...a) => log(...a);
  G.printErr = (...a) => error(...a);

  // Each api method, as the shim calls it: undefined or null, or text. Anything else is refused here, and again by the host.
  const host = new Proxy({__proto__: null}, {
    get: (_, method) => (...args) => {
      let list = '[' + stringify(Str(method));
      for (let i = 0; i < args.length; i++) {
        const v = args[i];
        if (v !== undefined && v !== null && typeof v !== 'string') throw new TypeError('api.' + Str(method) + ' takes text only');
        list += ',' + (typeof v === 'string' ? stringify(v) : 'null');
      }
      const answer = raw(list + ']');
      if (typeof answer !== 'string') throw new Err('the host did not answer');
      return answer;
    },
  });
  const [api, text] = evil(shimText)(host);
  const registry = evil(fnText);
  /** Saved functions, callable as fn.NAME: each parses on its own, and a broken one fails only when it is used. */
  const define = (list) => {
    const r = registry();
    for (const f of parse(list)) {
      try { r.define(f.name, evil('(() => {\n' + f.code + '\n;return typeof ' + f.name + " === 'function' ? " + f.name + ' : undefined;\n})')); }
      catch (e) { r.broken(f.name, e.message); }
    }
    defineProperty(G, 'fn', {value: r.seal(), writable: true, enumerable: true, configurable: true});
  };
  G.api = api;

  // Bun's node:vm looks every built-in up through a slow path that the JIT can't optimize, which made a loop with Math.imul
  // 26 times slower. A lexical binding of the same name is found first, and is fast. The worker makes those a run can have.
  const fixed = ['undefined', 'NaN', 'Infinity', 'globalThis', 'eval', 'fn'], values = {__proto__: null};
  for (const k of getOwnPropertyNames(G)) if (!fixed.includes(k)) values[k] = G[k];

  const describe = (e) => {
    try {
      if (isErr(e)) return [Str(e), Str(e.stack), e.name === 'SyntaxError' && e.sourceURL === 'agent.js' && whole(e.line) && e.line > 0 ? e.line : 0];
      return [typeof e === 'object' && e !== null ? show(e) : Str(e), '', 0];
    } catch { return ['an error that has no text', '', 0]; }
  };
  return {values, text, describe, define, noImport: () => new TypeError('there is no import() here')};
})
