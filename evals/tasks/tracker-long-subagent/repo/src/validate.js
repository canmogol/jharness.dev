import { isDate } from "./dates.js";

export class ValidationError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

const NAME_MESSAGE = "name must be text of 1 to 60 characters without control characters";

const checks = {
  name(value) {
    if (typeof value !== "string") throw new ValidationError(NAME_MESSAGE, "name");
    const name = value.trim();
    if (name === "" || [...name].length > 60 || /\p{Cc}/u.test(name)) {
      throw new ValidationError(NAME_MESSAGE, "name");
    }
    return name;
  },
  color(value) {
    if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) {
      throw new ValidationError("color must be a color of the form #rrggbb", "color");
    }
    return value.toLowerCase();
  },
  goal(value) {
    if (!Number.isInteger(value) || value < 1 || value > 7) {
      throw new ValidationError("goal must be a whole number from 1 to 7", "goal");
    }
    return value;
  },
  archived(value) {
    if (typeof value !== "boolean") {
      throw new ValidationError("archived must be true or false", "archived");
    }
    return value;
  },
};

function checkFields(body, allowed) {
  const proto = typeof body === "object" && body !== null ? Object.getPrototypeOf(body) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    throw new ValidationError("body must be a JSON object");
  }
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new ValidationError(`unknown field "${key}"; expected only ${allowed.join(", ")}`, key);
    }
  }
}

export function validateNewHabit(body) {
  const fields = ["name", "color", "goal"];
  checkFields(body, fields);
  // A missing field is undefined, which its check rejects.
  return Object.fromEntries(fields.map((f) => [f, checks[f](Object.hasOwn(body, f) ? body[f] : undefined)]));
}

export function validatePatch(body) {
  const fields = ["name", "color", "goal", "archived"];
  checkFields(body, fields);
  const keys = Object.keys(body);
  if (keys.length === 0) {
    throw new ValidationError(`expected at least one of ${fields.join(", ")}`);
  }
  return Object.fromEntries(keys.map((f) => [f, checks[f](body[f])]));
}

export function validateDay(date, today) {
  if (!isDate(date)) {
    throw new ValidationError("date must be a real day of the form YYYY-MM-DD", "date");
  }
  if (date > today) {
    throw new ValidationError(`date must not be after today (${today})`, "date");
  }
  return date;
}
