// "JHarness message flow" (spec 266, D-319). The first scenario's steps and the pipes' are in the page. The recording, message-flow.json, loads
// when a step is opened or another scenario is picked. What it holds is text from files and from a model: it reaches the page as text only.
(function () {
  "use strict";
  var SIZE = "about 0.9 MB, 0.1 MB compressed";
  var LANES = ["You", "JHarness", "Main agent", "Subagent", "Model"];
  var COLORS = ["you", "jh", "ma", "su", "mod"];
  var $ = function (id) { return document.getElementById(id); };
  var steps = $("steps"), pipes = $("pipes"), say = $("say"), bars = $("bars"), whole = $("whole");
  var barTemplate = bars.querySelector("li").cloneNode(true);
  var template = steps.querySelector(".st").cloneNode(true);
  var recording = null; // once it is here
  var loading = null;
  var current = 0; // which scenario the rows show
  var picked = false; // whether the rows are the script's, no longer the page's

  function number(n) { return n.toLocaleString("en-US"); }

  function el(tag, name, text) {
    var e = document.createElement(tag);
    if (name) { e.className = name; }
    if (text !== undefined) { e.textContent = text; }
    return e;
  }

  // Whether the rest of this script can show it: half a file, or another one, is said like a failed download.
  function isRecording(d) {
    var held = function (i) { return typeof i !== "number" || typeof d.strings[i] === "string"; };
    var whole = function (steps) {
      return Array.isArray(steps) && steps.length > 0 && steps.every(function (s) {
        return s && Array.isArray(s.p) && Array.isArray(s.e) && s.e.every(held) && s.p.every(function (x) { return held(x[2]); });
      });
    };
    return Boolean(d) && Array.isArray(d.strings) && Array.isArray(d.flows) && d.flows.length > 0 && whole(d.pipes) &&
      d.flows.every(function (f) { return f && held(f.screen) && whole(f.steps); });
  }

  // One download at a time; after a failure the next wish tries again.
  function load() {
    if (!loading) {
      say.textContent = "Loading the recording (" + SIZE + ")…";
      loading = fetch("message-flow.json").then(function (r) {
        if (!r.ok) { throw new Error("HTTP " + r.status); }
        return r.json();
      }).then(function (data) {
        if (!isRecording(data)) { throw new Error("not a recording"); }
        recording = data;
        say.textContent = "";
        return data;
      });
      loading.catch(function () {
        loading = null;
        say.textContent = "The recording couldn't be loaded. Open a step or pick a scenario to try again; the first scenario's steps stay readable.";
      });
    }
    return loading;
  }

  // The recording holds each text once, and numbers in its place.
  function unpack(o) {
    if (Array.isArray(o)) { return o.map(unpack); }
    if (o && typeof o === "object") {
      if ("$" in o) { return recording.strings[o.$]; }
      if ("$j" in o) { return o.$j.map(function (i) { return recording.strings[i]; }).join(""); }
      return Object.fromEntries(Object.entries(o).map(function (pair) { return [pair[0], unpack(pair[1])]; }));
    }
    return o;
  }

  function textOf(content) {
    return typeof content === "string" ? content : content.map(function (b) { return b.text; }).join("\n");
  }

  // ---- What an opened step shows

  function pre(text, name, kind) {
    var p = el("pre", kind === "term" ? "term" : "", text);
    p.tabIndex = 0;
    p.setAttribute("role", "region");
    p.setAttribute("aria-label", name);
    return p;
  }

  function copy(text) {
    var b = el("button", "chip copy", "Copy");
    b.type = "button";
    b.addEventListener("click", function () {
      var done = function (words) {
        b.textContent = words;
        setTimeout(function () { b.textContent = "Copy"; }, 2000);
      };
      if (!navigator.clipboard) { done("Select and copy"); return; }
      navigator.clipboard.writeText(text).then(function () { done("Copied"); }, function () { done("Select and copy"); });
    });
    return b;
  }

  function part(name, small, children, open) {
    var d = el("details", "part"), s = el("summary", "", name + " ");
    if (small) { s.appendChild(el("small", "", small)); }
    d.appendChild(s);
    children.forEach(function (c) { d.appendChild(c); });
    d.open = Boolean(open);
    return d;
  }

  function characters(text) { return number(text.length) + " characters"; }

  function kids(children) {
    var k = el("div", "kids");
    children.forEach(function (c) { k.appendChild(c); });
    return k;
  }

  // A system prompt by its parts, as they are sent, and each part by its headings.
  var PARTS = ["the rules and the api", "the tools", "the project", "this agent"];

  function systemParts(system) {
    var blocks = typeof system === "string" ? [{ text: system }] : system;
    return blocks.map(function (b, i) {
      var sections = b.text.split(/^(?=# )/m).filter(function (t) { return t.trim(); }).map(function (t) {
        var title = /^# (.*)/.exec(t);
        return part(title ? title[1] : "Before the first heading", characters(t), [pre(t, title ? title[1] : "Before the first heading")]);
      });
      var name = blocks.length === PARTS.length ? "Part " + (i + 1) + ": " + PARTS[i] : blocks.length > 1 ? "Part " + (i + 1) : "Its text";
      return part(name, characters(b.text) + (b.cache_control ? ", marked for the cache" : ""), [kids(sections)]);
    });
  }

  function requestParts(body) {
    var last = body.messages.length - 1;
    var all = textOf(body.system);
    return [part("System prompt", characters(all), [kids(systemParts(body.system))])].concat(body.messages.map(function (m, i) {
      var t = textOf(m.content);
      var marked = typeof m.content !== "string" && m.content.some(function (b) { return b.cache_control; });
      var name = "Message " + (i + 1) + (m.role === "user" ? ", to the model" : ", from the model");
      return part(name, characters(t) + (i === last && i ? ", new" : "") + (marked ? ", marked for the cache" : ""), [pre(t, name)], i === last);
    }));
  }

  function shown(step, p, open) {
    var name = p[0], kind = p[1];
    if (kind === "ctx") {
      var body = unpack(p[2]);
      return part(name, body.messages.length + 1 + " parts", [kids(requestParts(body))], open);
    }
    if (kind === "http") {
      var sent = unpack(step.p[0][2]);
      var head = Object.keys(p[2].head).map(function (k) { return k + ": " + p[2].head[k]; }).join("\n");
      return part(name, "headers and JSON, with line breaks for reading", [copy(JSON.stringify(sent)),
        pre("POST /v1/messages HTTP/1.1\n" + head + "\n\n" + JSON.stringify(sent, null, 2), name)]);
    }
    if (kind === "sys") {
      var system = unpack(p[2]);
      return part(name, characters(textOf(system)), [kids(systemParts(system))], open);
    }
    var text = recording.strings[p[2]];
    return part(name, kind === "term" ? "" : characters(text), [copy(text), pre(text, name, kind)], open);
  }

  function fill(row, step) {
    if (row.dataset.full) { return; }
    row.dataset.full = "1";
    var body = row.querySelector(".body");
    if (row.classList.contains("run")) {
      var link = el("a", "", "How this process and JHarness talk");
      link.href = "#inside";
      var p = el("p", "n");
      p.appendChild(link);
      body.appendChild(p);
    }
    // A row shows the first lines of its step; where the first part is that same text, the lines go.
    row.classList.toggle("whole", step.p.length > 0 && ["text", "code", "ctx"].indexOf(step.p[0][1]) >= 0);
    step.p.forEach(function (x, i) { body.appendChild(shown(step, x, i === 0)); });
    if (step.e.length) {
      var log = step.e.map(function (i) { return JSON.stringify(JSON.parse(recording.strings[i]), null, 2); }).join("\n\n");
      body.appendChild(part("In the session log", step.e.length + (step.e.length > 1 ? " events" : " event"), [pre(log, "Session log")]));
    }
  }

  function open(row) {
    var list = function () { return row.parentNode === pipes ? recording.pipes : recording.flows[current].steps; };
    if (recording) { fill(row, list()[row.dataset.i]); return; }
    var body = row.querySelector(".body"), wait = body.querySelector(".wait") || body.appendChild(el("p", "n wait"));
    wait.textContent = "Loading the recording (" + SIZE + ")…";
    load().then(function () {
      wait.remove();
      if (row.isConnected) { fill(row, list()[row.dataset.i]); }
    }, function () {
      wait.textContent = "The recording couldn't be loaded. Close the step and open it again to try once more.";
    });
  }

  // `toggle` doesn't bubble, so it is caught on its way down.
  [steps, pipes].forEach(function (box) {
    box.addEventListener("toggle", function (e) {
      if (e.target.classList.contains("st") && e.target.open) { open(e.target); }
    }, true);
  });

  // Going back by keyboard: Firefox leaves a row where it is when a part of it shows, though the lanes' names cover its title. The other
  // browsers go by the scroll margin in pages.css.
  [steps, pipes].forEach(function (box) {
    box.addEventListener("focusin", function (e) {
      if (!e.target.matches(":focus-visible")) { return; }
      requestAnimationFrame(function () {
        var covered = box.previousElementSibling.getBoundingClientRect().bottom - e.target.getBoundingClientRect().top;
        if (covered > 0) { window.scrollBy({ top: -covered - 8, behavior: "instant" }); }
      });
    });
  });

  // ---- The rows of another scenario: each is a copy of one that the page came with

  function kindOf(s) {
    return [4, 0, 2, 3].filter(function (lane) { return s.a === lane || s.b === lane; }).map(function (lane) { return COLORS[lane]; })[0] || "jh";
  }

  function row(s, i) {
    var r = template.cloneNode(true), q = function (x) { return r.querySelector(x); };
    r.className = "st " + kindOf(s) + (s.run ? " run" : "") + (s.u ? " seen" : "");
    r.dataset.i = i;
    q(".t").textContent = (s.t / 1000).toFixed(1) + " s";
    q(".wire i").className = s.a === s.b ? "self at" + s.a : (s.b > s.a ? "r" : "l") + " at" + Math.min(s.a, s.b) + " w" + Math.abs(s.a - s.b);
    q(".c b").textContent = s.h;
    q(".way").textContent = s.a === s.b ? LANES[s.a] : LANES[s.a] + " → " + LANES[s.b];
    q(".x").textContent = s.x;
    q(".n").textContent = s.n;
    return r;
  }

  // A request's bar: the system prompt, then the conversation in its agent's color.
  function bar(z, most) {
    var li = barTemplate.cloneNode(true), rects = li.querySelectorAll("rect"), first = z[0] / most * 100;
    li.querySelector(".bl").textContent = "Request " + z[4] + ", " + (z[3] === 1 ? "JHarness, for a summary" : LANES[z[3]].toLowerCase());
    li.querySelector(".bn").textContent = number(z[0]) + " + " + number(z[1]);
    rects[0].setAttribute("width", first + "%");
    rects[1].setAttribute("class", COLORS[z[3]]);
    rects[1].setAttribute("x", first + "%");
    rects[1].setAttribute("width", Math.max(z[1] / most * 100, 0.4) + "%");
    return li;
  }

  // ---- The buttons

  function press(buttons, on) {
    Array.prototype.forEach.call(buttons, function (b) { b.setAttribute("aria-pressed", String(on(b))); });
  }

  function pick(id) {
    load().then(function () {
      var found = recording.flows.findIndex(function (f) { return f.id === id; });
      current = Math.max(found, 0);
      var flow = recording.flows[current];
      press($("pick").children, function (b) { return b.dataset.id === flow.id; });
      $("flow-title").textContent = flow.title;
      $("flow-about").textContent = flow.about;
      steps.replaceChildren.apply(steps, flow.steps.map(row));
      var sizes = flow.steps.filter(function (x) { return x.z; }).map(function (x) { return x.z; });
      var most = Math.max.apply(null, sizes.map(function (z) { return z[0] + z[1]; }));
      bars.replaceChildren.apply(bars, sizes.map(function (z) { return bar(z, most); }));
      whole.open = false;
      whole.lastElementChild.replaceChildren();
      picked = true;
      say.textContent = "“" + flow.title + "”: " + flow.steps.length + " steps.";
    }, function () {});
  }

  $("pick").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) { return; }
    history.replaceState(null, "", "#" + b.dataset.id);
    pick(b.dataset.id);
  });

  $("tools").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) { return; }
    if (b.dataset.show) {
      steps.dataset.show = b.dataset.show;
      press($("tools").querySelectorAll("[data-show]"), function (x) { return x === b; });
      return;
    }
    var all = b.id === "open-all";
    var set = function () { Array.prototype.forEach.call(steps.children, function (r) { r.open = all; }); };
    if (all) { load().then(set, function () {}); } else { set(); }
  });

  // An address such as /message-flow#background opens that scenario.
  function fromAddress() {
    var id = location.hash.slice(1);
    var known = Array.prototype.some.call($("pick").children, function (b) { return b.dataset.id === id; });
    if (known && (picked || id !== "main")) { pick(id); }
  }

  window.addEventListener("hashchange", fromAddress);
  $("pick").hidden = false;
  $("tools").hidden = false;
  whole.hidden = false;
  whole.addEventListener("toggle", function () {
    var box = whole.lastElementChild;
    if (!whole.open || box.firstChild) { return; }
    load().then(function () {
      if (!box.firstChild) { box.appendChild(pre(recording.strings[recording.flows[current].screen], "The whole terminal", "term")); }
    }, function () { whole.open = false; });
  });
  fromAddress();
})();
