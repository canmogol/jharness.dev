import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStorage, StorageError } from '../src/storage.js';

const habit = (changes = {}) => ({
  id: 'a', name: 'Read', color: '#3366cc', goal: 5, archived: false, done: ['2026-12-31', '2027-01-01'], ...changes,
});

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'habits-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a missing file loads as empty and is not created', async (t) => {
  const dir = await folder(t);
  assert.deepEqual(await createStorage(join(dir, 'habits.json')).load(), { version: 2, habits: [] });
  assert.deepEqual(await readdir(dir), []);
});

test('update creates folders, writes and returns the result', async (t) => {
  const dir = await folder(t);
  const file = join(dir, 'a', 'b', 'habits.json');
  const result = await createStorage(file).update((data) => {
    data.habits.push(habit());
    return 'added';
  });
  assert.equal(result, 'added');
  assert.deepEqual(await createStorage(file).load(), { version: 2, habits: [habit()] });
  assert.deepEqual(await readdir(join(dir, 'a', 'b')), ['habits.json']);
});

test('concurrent updates are not lost', async (t) => {
  const storage = createStorage(join(await folder(t), 'habits.json'));
  const ids = Array.from({ length: 25 }, (_, i) => String(i));
  const results = await Promise.all(ids.map((id) => storage.update((data) => {
    data.habits.push(habit({ id }));
    return id;
  })));
  assert.deepEqual(results, ids);
  assert.deepEqual((await storage.load()).habits.map((h) => h.id), ids);
});

test('a throwing mutator writes nothing and later updates work', async (t) => {
  const storage = createStorage(join(await folder(t), 'habits.json'));
  const boom = new Error('boom');
  const failed = storage.update((data) => {
    data.habits.push(habit());
    throw boom;
  });
  const next = storage.update((data) => data.habits.length);
  await assert.rejects(failed, (error) => error === boom);
  assert.equal(await next, 0);
});

test('damaged files are reported and never overwritten', async (t) => {
  const file = join(await folder(t), 'habits.json');
  const wrap = (...habits) => JSON.stringify({ version: 1, habits });
  const cases = {
    'empty': '',
    'bad JSON': '{"version": 1,',
    'null': 'null',
    'array': '[]',
    'wrong version': '{"version": 0, "habits": []}',
    'habits not a list': '{"version": 1, "habits": {}}',
    'extra top field': '{"version": 1, "habits": [], "x": 1}',
    'habit not an object': wrap(null),
    'extra habit field': wrap(habit({ x: 1 })),
    'empty id': wrap(habit({ id: '' })),
    'numeric id': wrap(habit({ id: 1 })),
    'empty name': wrap(habit({ name: '' })),
    'untrimmed name': wrap(habit({ name: ' Read' })),
    'long name': wrap(habit({ name: 'x'.repeat(61) })),
    'control character': wrap(habit({ name: 'a\tb' })),
    'upper-case color': wrap(habit({ color: '#3366CC' })),
    'short color': wrap(habit({ color: '#36c' })),
    'goal 0': wrap(habit({ goal: 0 })),
    'goal 8': wrap(habit({ goal: 8 })),
    'goal string': wrap(habit({ goal: '3' })),
    'archived string': wrap(habit({ archived: 'no' })),
    'done missing': wrap(habit({ done: undefined })),
    'impossible date': wrap(habit({ done: ['2027-02-29'] })),
    'unsorted done': wrap(habit({ done: ['2027-01-02', '2027-01-01'] })),
    'repeated day': wrap(habit({ done: ['2027-01-01', '2027-01-01'] })),
    'duplicate ids': wrap(habit(), habit()),
  };
  const storage = createStorage(file);
  const expected = (error) => error instanceof StorageError && error.name === 'StorageError'
    && error.message.includes(file) && /fix or move/i.test(error.message);
  for (const [label, text] of Object.entries(cases)) {
    await writeFile(file, text);
    await assert.rejects(storage.load(), expected, label);
    await assert.rejects(storage.update(() => assert.fail('mutator ran')), expected, label);
    assert.equal(await readFile(file, 'utf8'), text, label);
  }
  await writeFile(file, wrap(habit()));
  assert.equal((await storage.load()).habits.length, 1);
});

test('invalid data from a mutator is not written', async (t) => {
  const dir = await folder(t);
  const storage = createStorage(join(dir, 'habits.json'));
  await assert.rejects(storage.update((data) => data.habits.push(habit({ goal: 9 }))), StorageError);
  assert.deepEqual(await readdir(dir), []);
});

test('the temporary file is removed when the rename fails', async (t) => {
  const dir = await folder(t);
  const file = join(dir, 'habits.json');
  // A folder that appears at the target after loading makes the rename fail.
  await assert.rejects(createStorage(file).update(() => mkdirSync(file)));
  assert.deepEqual(await readdir(dir), ['habits.json']);
});
