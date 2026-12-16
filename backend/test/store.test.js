import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { TaskStore } from '../src/store.js';

async function tempFile(name = 'tasks.json') {
  const dir = await mkdtemp(path.join(tmpdir(), 'taskflow-store-'));
  return path.join(dir, name);
}

describe('TaskStore', () => {
  it('creates the JSON file (and its directory) when absent', async () => {
    const file = await tempFile(path.join('nested', 'deeper', 'tasks.json'));
    await assert.rejects(access(file));

    const store = await new TaskStore(file).init();

    await access(file);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      version: 2,
      tasks: [],
      goals: [],
      projects: [],
      dailyPlans: [],
      focusSessions: [],
      activityEvents: [],
      reminders: [],
    });
    assert.deepEqual(store.list(), []);
  });

  it('persists tasks across store instances', async () => {
    const file = await tempFile();

    const first = await new TaskStore(file).init();
    const created = await first.create('survive a restart');
    await first.update(created.id, { completed: true });

    const second = await new TaskStore(file).init();
    const tasks = second.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, created.id);
    assert.equal(tasks[0].title, 'survive a restart');
    assert.equal(tasks[0].completed, true);
  });

  it('persists deletions', async () => {
    const file = await tempFile();
    const first = await new TaskStore(file).init();
    const keep = await first.create('keep');
    const drop = await first.create('drop');
    assert.equal(await first.remove(drop.id), true);

    const second = await new TaskStore(file).init();
    assert.deepEqual(
      second.list().map((t) => t.id),
      [keep.id],
    );
  });

  it('orders a same-millisecond batch newest-created first', async () => {
    const file = await tempFile();
    const store = await new TaskStore(file).init();

    // Created without awaiting a clock tick, so several share a createdAt.
    const created = [];
    for (let i = 0; i < 25; i += 1) {
      created.push(await store.create(`task-${i}`));
    }

    assert.deepEqual(
      store.list().map((t) => t.title),
      created.map((t) => t.title).reverse(),
    );
  });

  it('serializes concurrent writes without losing any', async () => {
    const file = await tempFile();
    const store = await new TaskStore(file).init();

    await Promise.all(
      Array.from({ length: 20 }, (unused, i) => store.create(`concurrent-${i}`)),
    );

    assert.equal(store.list().length, 20);

    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.version, 2);
    assert.equal(onDisk.tasks.length, 20);
  });

  it('leaves no temp files behind', async () => {
    const file = await tempFile();
    const store = await new TaskStore(file).init();
    await store.create('tidy');

    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(path.dirname(file));
    assert.deepEqual(entries, ['tasks.json']);
  });

  it('returns null when updating a missing task and false when removing one', async () => {
    const store = await new TaskStore(await tempFile()).init();
    assert.equal(await store.update('nope', { completed: true }), null);
    assert.equal(await store.remove('nope'), false);
  });

  it('does not expose its internal task objects', async () => {
    const store = await new TaskStore(await tempFile()).init();
    const created = await store.create('immutable');

    created.title = 'mutated';
    store.list()[0].completed = true;

    const fresh = store.list()[0];
    assert.equal(fresh.title, 'immutable');
    assert.equal(fresh.completed, false);
  });

  it('treats an empty file as an empty collection', async () => {
    const file = await tempFile();
    await writeFile(file, '   \n', 'utf8');

    const store = await new TaskStore(file).init();
    assert.deepEqual(store.list(), []);
  });

  it('fails loudly on a corrupt file', async () => {
    const file = await tempFile();
    await writeFile(file, '{not json', 'utf8');
    await assert.rejects(new TaskStore(file).init(), /not valid JSON/);
  });

  it('fails closed on an unversioned object rather than overwriting it', async () => {
    const file = await tempFile();
    const original = '{"tasks":[]}';
    await writeFile(file, original, 'utf8');

    await assert.rejects(new TaskStore(file).init(), /unsupported storage version/);
    // The file must be left exactly as it was found.
    assert.equal(await readFile(file, 'utf8'), original);
  });

  it('backfills missing fields on tasks read from disk', async () => {
    const file = await tempFile();
    await writeFile(file, JSON.stringify([{ title: 'legacy' }]), 'utf8');

    const store = await new TaskStore(file).init();
    const [task] = store.list();
    assert.equal(task.title, 'legacy');
    assert.equal(task.completed, false);
    assert.equal(typeof task.id, 'string');
    assert.ok(task.id.length > 0);
    assert.equal(typeof task.createdAt, 'string');
    assert.equal(task.updatedAt, task.createdAt);
  });

  it('refuses use before init()', () => {
    const store = new TaskStore('/tmp/never-initialized.json');
    assert.throws(() => store.list(), /init\(\)/);
  });
});
