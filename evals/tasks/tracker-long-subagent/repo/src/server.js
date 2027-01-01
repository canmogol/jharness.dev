import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { todayLocal } from "./dates.js";
import { habitStats } from "./stats.js";
import { StorageError } from "./storage.js";
import { ValidationError, validateDay, validateNewHabit, validatePatch } from "./validate.js";

const MAX_BODY = 10 * 1024;
const HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d*)?$/i;

const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
]);

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function send(res, status, headers, body) {
  res.writeHead(status, { "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  send(res, status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...headers,
  }, body);
}

// Reads the whole body; what is over the limit is discarded, so the client can still read the 413.
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) throw new HttpError(413, "body must be at most 10 KB");
  return Buffer.concat(chunks);
}

function parseJson(req, raw) {
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Content-Type must be application/json");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new HttpError(400, "body must be valid JSON");
  }
}

function findHabit(data, id) {
  const habit = data.habits.find((h) => h.id === id);
  if (!habit) throw new HttpError(404, "habit not found");
  return habit;
}

const withStats = (habit, today) => ({ ...habit, stats: habitStats(habit, today) });

// Returns the handlers of an API path by method, or null if the path is unknown.
function apiRoute(path, { storage, today }) {
  if (path === "/api/habits") {
    return {
      async GET() {
        const data = await storage.load();
        const now = today();
        return [200, { today: now, habits: data.habits.map((h) => withStats(h, now)) }];
      },
      async POST(req, raw) {
        const fields = validateNewHabit(parseJson(req, raw));
        const habit = await storage.update((data) => {
          const created = { id: randomUUID(), ...fields, archived: false, done: [] };
          data.habits.push(created);
          return created;
        });
        return [201, { habit: withStats(habit, today()) }, { Location: `/api/habits/${habit.id}` }];
      },
    };
  }

  const match = /^\/api\/habits\/([^/]+)(?:\/days\/([^/]+))?$/.exec(path);
  if (!match) return null;
  const [, id, date] = match;

  if (date === undefined) {
    return {
      async PATCH(req, raw) {
        const changes = validatePatch(parseJson(req, raw));
        const habit = await storage.update((data) => Object.assign(findHabit(data, id), changes));
        return [200, { habit: withStats(habit, today()) }];
      },
      async DELETE() {
        await storage.update((data) => {
          data.habits.splice(data.habits.indexOf(findHabit(data, id)), 1);
        });
        return [204];
      },
    };
  }

  const setDay = async (ticked) => {
    const now = today();
    validateDay(date, now);
    const habit = await storage.update((data) => {
      const found = findHabit(data, id);
      if (found.archived) throw new HttpError(409, "habit is archived; restore it to change its days");
      const days = new Set(found.done);
      if (ticked) days.add(date);
      else days.delete(date);
      found.done = [...days].sort();
      return found;
    });
    return [200, { habit: withStats(habit, now) }];
  };
  return { PUT: () => setDay(true), DELETE: () => setDay(false) };
}

function checkMethod(req, allowed) {
  if (!allowed.includes(req.method)) {
    throw new HttpError(405, "method not allowed", { Allow: allowed.join(", ") });
  }
}

async function serveStatic(req, res, publicDir, [file, type]) {
  checkMethod(req, ["GET", "HEAD"]);
  let content;
  try {
    content = await readFile(join(publicDir, file));
  } catch (error) {
    if (error.code === "ENOENT") throw new HttpError(404, "not found");
    throw error;
  }
  const headers = { "Content-Type": type, "Content-Length": content.length };
  if (type.startsWith("text/html")) headers["Content-Security-Policy"] = "default-src 'self'";
  send(res, 200, headers, req.method === "HEAD" ? undefined : content);
}

export function createServer({ storage, publicDir, today = () => todayLocal() }) {
  async function handle(req, res) {
    if (!HOST.test(req.headers.host ?? "")) throw new HttpError(403, "Host not allowed");
    const path = req.url.split("?")[0];

    const file = STATIC_FILES.get(path);
    if (file) return serveStatic(req, res, publicDir, file);

    const route = apiRoute(path, { storage, today });
    if (!route) throw new HttpError(404, "not found");
    checkMethod(req, Object.keys(route));
    const [status, value, headers] = await route[req.method](req, await readBody(req));
    if (status === 204) return send(res, 204, {});
    sendJson(res, status, value, headers);
  }

  // requireHostHeader: false, so a missing Host gets our 403 like any other wrong one.
  return http.createServer({ requireHostHeader: false }, (req, res) => {
    handle(req, res).catch((error) => {
      // The client went away while sending: there is nobody to answer.
      if (req.destroyed && !req.complete) return;
      let status = 500;
      let message = "internal server error";
      let field;
      let headers = {};
      if (error instanceof HttpError) {
        ({ status, message, headers } = error);
      } else if (error instanceof ValidationError) {
        ({ message, field } = error);
        status = 400;
      } else if (error instanceof StorageError) {
        message = error.message;
      } else {
        console.error(error);
      }
      req.resume(); // discard a body nobody read
      sendJson(res, status, { error: { message, field } }, headers);
    });
  });
}
