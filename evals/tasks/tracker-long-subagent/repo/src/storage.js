import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDate } from './dates.js';

export class StorageError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'StorageError';
  }
}

const HABIT_KEYS = ['id', 'name', 'color', 'goal', 'archived', 'done'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function unknownKey(object, allowed) {
  return Object.keys(object).find((key) => !allowed.includes(key));
}

// What is wrong with one habit, or undefined.
function habitProblem(habit) {
  if (!isObject(habit)) return 'is not an object';
  const extra = unknownKey(habit, HABIT_KEYS);
  if (extra !== undefined) return `has an unknown field "${extra}"`;
  const { id, name, color, goal, archived, done } = habit;
  if (typeof id !== 'string' || id === '') return 'has an invalid id';
  if (typeof name !== 'string' || name !== name.trim() || name === '' || [...name].length > 60
    || /\p{Cc}/u.test(name)) return 'has an invalid name';
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/.test(color)) return 'has an invalid color';
  if (!Number.isInteger(goal) || goal < 1 || goal > 7) return 'has an invalid goal';
  if (typeof archived !== 'boolean') return 'has an invalid archived flag';
  if (!Array.isArray(done)) return 'has an invalid done list';
  if (!done.every(isDate)) return 'has an invalid date in done';
  if (done.some((date, i) => i > 0 && done[i - 1] >= date)) return 'has a done list that is not unique and sorted';
  return undefined;
}

// What is wrong with the whole file content, or undefined.
function dataProblem(data) {
  if (!isObject(data)) return 'the content is not an object';
  if (data.version !== 1) return 'the version is not 1';
  if (!Array.isArray(data.habits)) return 'habits is not a list';
  const extra = unknownKey(data, ['version', 'habits']);
  if (extra !== undefined) return `unknown field "${extra}"`;
  const ids = new Set();
  for (const [index, habit] of data.habits.entries()) {
    const problem = habitProblem(habit);
    if (problem) return `habit ${index + 1} ${problem}`;
    if (ids.has(habit.id)) return `habit ${index + 1} has a duplicate id`;
    ids.add(habit.id);
  }
  return undefined;
}

export function createStorage(filePath) {
  let queue = Promise.resolve();

  const damaged = (problem, cause) => new StorageError(
    `Cannot use ${filePath}: ${problem}. Fix or move the file.`, { cause });

  async function load() {
    let text;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, habits: [] };
      throw damaged(`it cannot be read (${error.message})`, error);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw damaged(`it is not valid JSON (${error.message})`, error);
    }
    const problem = dataProblem(data);
    if (problem) throw damaged(problem);
    return data;
  }

  async function save(data) {
    // Never write a file that load() would then reject.
    const problem = dataProblem(data);
    if (problem) throw new StorageError(`Refusing to write ${filePath}: ${problem}.`);
    await mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
      await rename(temporary, filePath);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  function update(mutator) {
    const result = queue.then(async () => {
      const data = await load();
      const value = mutator(data);
      await save(data);
      return value;
    });
    // A failed update must not block the ones after it.
    queue = result.catch(() => {});
    return result;
  }

  return { load, update };
}
