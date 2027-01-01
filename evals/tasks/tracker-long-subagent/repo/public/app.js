// The habit tracker page. Data from the server only ever reaches the DOM as text.

const THEME_KEY = "habits-theme";
const THEMES = ["system", "light", "dark"];
const DAYS_SHOWN = 14;

const $ = (selector) => document.querySelector(selector);
const errorBox = $("#error");
const addForm = $("#add");
const themeButton = $("#theme");

let today = null;
let habits = [];
let editing = null; // {id, name, color, goal} while a habit is being edited
let queue = Promise.resolve();
let adding = false;

// Theme

function readTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return THEMES.includes(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

let theme = readTheme();

function applyTheme() {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  themeButton.textContent = `Theme: ${theme}`;
}

themeButton.addEventListener("click", () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
  applyTheme();
});

// API

async function request(method, url, body) {
  const options = { method, cache: "no-store" };
  if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("Could not reach the server.");
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new Error(data?.error?.message ?? `The request failed (status ${response.status}).`);
  }
  return data;
}

async function load() {
  const data = await request("GET", "/api/habits");
  today = data.today;
  habits = data.habits;
  render();
}

// Requests run one after another, so an older answer never overwrites a newer one.
function enqueue(task) {
  queue = queue.then(async () => {
    try {
      await task();
    } catch (error) {
      errorBox.textContent = error.message;
    }
  });
  return queue;
}

// Makes a change, then reloads, also after a failure: the page may be out of date.
function change(task) {
  return enqueue(async () => {
    errorBox.textContent = "";
    let failure;
    try {
      await task();
    } catch (error) {
      failure = error;
    }
    try {
      await load();
    } catch (error) {
      failure ??= error;
    }
    if (failure) throw failure;
  });
}

const habitUrl = (id) => `/api/habits/${encodeURIComponent(id)}`;

// Dates, computed in UTC

function addDays(date, n) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + n)).toISOString().slice(0, 10);
}

const formatDate = (date, options) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

// Rendering

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// data-key identifies a control across renders, to keep the focus on it.
function button(text, key, onClick, label) {
  const node = el("button", { type: "button", textContent: text });
  node.dataset.key = key;
  if (label) node.setAttribute("aria-label", label);
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

const findKey = (key) => document.querySelector(`[data-key="${CSS.escape(key)}"]`);

// Black or white, whichever is easier to read on the color.
function inkFor(color) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

function habitItem(habit) {
  const item = el("li", { className: "habit" });
  item.style.setProperty("--habit-color", habit.color);
  item.style.setProperty("--habit-ink", inkFor(habit.color));
  return item;
}

function deleteButton(habit, key) {
  return button("Delete", key, () => {
    if (!confirm(`Delete "${habit.name}" and its history? This cannot be undone.`)) return;
    change(() => request("DELETE", habitUrl(habit.id)));
  }, `Delete ${habit.name}`);
}

function toggleDay(id, date) {
  change(async () => {
    // Read the state now, not at the click: an earlier click may have changed it.
    const done = habits.find((h) => h.id === id)?.done.includes(date);
    await request(done ? "DELETE" : "PUT", `${habitUrl(id)}/days/${date}`);
  });
}

function dayButtons(habit) {
  const group = el("div", { className: "days" });
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `Last ${DAYS_SHOWN} days of ${habit.name}`);
  const done = new Set(habit.done);
  for (let i = DAYS_SHOWN - 1; i >= 0; i--) {
    const date = addDays(today, -i);
    const label = `${habit.name}, ${formatDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`;
    const node = button("", `h:${habit.id}:day:${date}`, () => toggleDay(habit.id, date), label);
    node.className = "day";
    node.title = date;
    node.setAttribute("aria-pressed", String(done.has(date)));
    node.append(
      el("span", { textContent: formatDate(date, { weekday: "short" }) }),
      el("span", { textContent: String(Number(date.slice(8))) }),
      el("span", { className: "mark", textContent: done.has(date) ? "✓" : "" }),
    );
    group.append(node);
  }
  return group;
}

function statsLine({ currentStreak, longestStreak, week, last30 }) {
  const days = (n) => `${n} ${n === 1 ? "day" : "days"}`;
  return el("p", { className: "stats" },
    el("span", { textContent: `Current streak: ${days(currentStreak)}` }),
    el("span", { textContent: `Longest streak: ${days(longestStreak)}` }),
    el("span", { textContent: `This week: ${week.done} of ${week.goal} (${week.percent}%)` }),
    el("span", { textContent: `Last 30 days: ${last30.done} of ${last30.expected} (${last30.percent}%)` }),
  );
}

function closeEditor(id) {
  editing = null;
  render();
  findKey(`h:${id}:edit`)?.focus();
}

function editForm(habit) {
  const key = `h:${habit.id}:form`;
  const form = el("form", { className: "fields" });
  form.setAttribute("aria-label", `Edit ${habit.name}`);

  const field = (labelText, name, props) => {
    const input = el("input", { ...props, name });
    input.value = editing[name];
    input.dataset.key = `${key}:${name}`;
    input.addEventListener("input", () => { editing[name] = input.value; });
    return el("label", { className: name === "name" ? "grow" : "" }, labelText, input);
  };

  const save = button("Save", `${key}:save`);
  save.type = "submit";
  form.append(
    field("Name", "name", { required: true, autocomplete: "off" }),
    field("Color", "color", { type: "color" }),
    field("Days per week", "goal", { type: "number", min: "1", max: "7", step: "1", required: true }),
    save,
    button("Cancel", `${key}:cancel`, () => closeEditor(habit.id)),
  );
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeEditor(habit.id);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const draft = editing;
    const body = { name: draft.name, color: draft.color, goal: Number(draft.goal) };
    change(async () => {
      await request("PATCH", habitUrl(habit.id), body);
      if (editing === draft) editing = null;
    });
  });
  return form;
}

function activeItem(habit) {
  const item = habitItem(habit);
  item.append(
    el("div", { className: "title" },
      el("h3", { textContent: habit.name }),
      el("span", { className: "goal", textContent: `Goal: ${habit.goal} per week` }),
    ),
    dayButtons(habit),
    statsLine(habit.stats),
  );
  if (editing?.id === habit.id) {
    item.append(editForm(habit));
    return item;
  }
  item.append(el("div", { className: "actions" },
    button("Edit", `h:${habit.id}:edit`, () => {
      editing = { id: habit.id, name: habit.name, color: habit.color, goal: String(habit.goal) };
      render();
      findKey(`h:${habit.id}:form:name`)?.focus();
    }, `Edit ${habit.name}`),
    button("Archive", `h:${habit.id}:archive`, () => {
      change(() => request("PATCH", habitUrl(habit.id), { archived: true }));
    }, `Archive ${habit.name}`),
    deleteButton(habit, `h:${habit.id}:delete`),
  ));
  return item;
}

function archivedItem(habit) {
  const item = habitItem(habit);
  item.append(
    el("div", { className: "title" }, el("h3", { textContent: habit.name })),
    el("div", { className: "actions" },
      button("Restore", `a:${habit.id}:restore`, () => {
        change(() => request("PATCH", habitUrl(habit.id), { archived: false }));
      }, `Restore ${habit.name}`),
      deleteButton(habit, `a:${habit.id}:delete`),
    ),
  );
  return item;
}

// Where the focus goes when the control that had it is gone.
function fallbackFor(key) {
  const [kind, id] = key.split(":");
  return (kind === "h" && findKey(`h:${id}:edit`)) || findKey(kind === "a" ? "archive" : "active");
}

function render() {
  const focused = document.activeElement;
  const key = focused?.dataset.key;
  const caret = focused?.selectionStart;
  const caretEnd = focused?.selectionEnd;

  const active = habits.filter((h) => !h.archived);
  const archived = habits.filter((h) => h.archived);
  if (editing && !active.some((h) => h.id === editing.id)) editing = null;

  $("#habits").replaceChildren(...active.map(activeItem));
  $("#archived").replaceChildren(...archived.map(archivedItem));
  $("#active-empty").textContent = "No habits yet. Add one above.";
  $("#active-empty").hidden = active.length > 0;
  $("#archive-empty").hidden = archived.length > 0;

  // Focus outside the re-rendered controls stays where it is.
  if (!key || focused.isConnected) return;
  const same = findKey(key);
  if (!same) {
    fallbackFor(key)?.focus();
    return;
  }
  same.focus();
  // Only text inputs have a caret.
  if (typeof caret === "number") same.setSelectionRange(caret, caretEnd);
}

// Start

addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (adding) return;
  adding = true;
  const { name, color, goal } = addForm.elements;
  const body = { name: name.value, color: color.value, goal: Number(goal.value) };
  change(async () => {
    await request("POST", "/api/habits", body);
    addForm.reset();
  }).finally(() => { adding = false; });
});

// The day may have changed while the page was in the background.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") enqueue(load);
});

applyTheme();
enqueue(async () => {
  try {
    await load();
  } catch (error) {
    $("#active-empty").textContent = "Could not load your habits. Reload the page to try again.";
    throw error;
  }
});
