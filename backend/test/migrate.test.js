import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { TaskStore } from '../src/store.js';

async function tempFile() {
  const dir = await mkdtemp(path.join(tmpdir(), 'atlas-migrate-'));
  return path.join(dir, 'tasks.json');
}

/** Synthetic v1 records. Never use a workspace export in tests. */
const LEGACY_TASKS = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Sample task A',
    completed: true,
    createdAt: '2025-01-01T10:00:00.000Z',
    updatedAt: '2025-01-02T12:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    title: 'Sample task B',
    completed: false,
    createdAt: '2025-01-03T08:00:00.000Z',
    updatedAt: '2025-01-03T08:00:00.000Z',
  },
];

async function withLegacyFile(tasks = LEGACY_TASKS) {
  const file = await tempFile();
  const original = JSON.stringify(tasks, null, 2);
  await writeFile(file, original, 'utf8');
  return { file, original };
}

describe('v1 → v2 migration', () => {
  it('preserves every id, title, completion value and timestamp exactly', async () => {
    const { file } = await withLegacyFile();
    const store = await new TaskStore(file).init();

    const byId = new Map(store.list().map((t) => [t.id, t]));
    assert.equal(byId.size, 2);

    for (const legacy of LEGACY_TASKS) {
      const migrated = byId.get(legacy.id);
      assert.ok(migrated, `task ${legacy.id} survived`);
      assert.equal(migrated.title, legacy.title);
      assert.equal(migrated.completed, legacy.completed);
      assert.equal(migrated.createdAt, legacy.createdAt);
      assert.equal(migrated.updatedAt, legacy.updatedAt);
    }
  });

  it('adds defaults only for missing fields', async () => {
    const { file } = await withLegacyFile();
    const store = await new TaskStore(file).init();

    for (const task of store.list()) {
      assert.equal(task.description, '');
      assert.equal(task.priority, 'medium');
      assert.equal(task.durationMinutes, null);
      assert.equal(task.dueAt, null);
      assert.deepEqual(task.dependsOn, []);
      assert.equal(task.goalId, null);
      assert.equal(task.projectId, null);
      assert.equal(task.postponedCount, 0);
    }
  });

  it('never infers completedAt, even for an already-completed task', async () => {
    const { file } = await withLegacyFile();
    const store = await new TaskStore(file).init();

    const completed = store.list().find((t) => t.completed);
    assert.ok(completed, 'the completed legacy task is present');
    assert.equal(
      completed.completedAt,
      null,
      'v1 never recorded when a task was finished, so this must stay null',
    );
  });

  it('fabricates no activity events for imported tasks', async () => {
    const { file } = await withLegacyFile();
    const store = await new TaskStore(file).init();

    assert.deepEqual(store.collection('activityEvents'), []);
    assert.deepEqual(store.collection('focusSessions'), []);
  });

  it('backs up the original bytes before the first v2 write', async () => {
    const { file, original } = await withLegacyFile();
    const store = await new TaskStore(file).init();

    assert.ok(store.backupPath, 'a backup path is recorded');
    assert.match(path.basename(store.backupPath), /^tasks\.json\.v1-backup-.+/);
    assert.equal(
      await readFile(store.backupPath, 'utf8'),
      original,
      'the backup is a byte-for-byte copy of the v1 file',
    );
  });

  it('writes the migrated document to the original path', async () => {
    const { file } = await withLegacyFile();
    await new TaskStore(file).init();

    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.version, 2);
    assert.equal(onDisk.tasks.length, 2);
    assert.deepEqual(onDisk.goals, []);
    assert.deepEqual(onDisk.activityEvents, []);
  });

  it('migrates only once — reopening finds v2 and writes no second backup', async () => {
    const { file } = await withLegacyFile();
    await new TaskStore(file).init();

    const second = await new TaskStore(file).init();
    assert.equal(second.backupPath, null, 'no backup on a document that is already v2');

    const entries = await readdir(path.dirname(file));
    const backups = entries.filter((name) => name.includes('v1-backup'));
    assert.equal(backups.length, 1, 'exactly one backup exists');
  });

  it('survives a round trip with the migrated data intact', async () => {
    const { file } = await withLegacyFile();
    const first = await new TaskStore(file).init();
    const before = first.list();

    const second = await new TaskStore(file).init();
    assert.deepEqual(second.list(), before);
  });

  it('migrates an empty legacy array', async () => {
    const { file } = await withLegacyFile([]);
    const store = await new TaskStore(file).init();
    assert.deepEqual(store.list(), []);
    assert.equal(store.version, 2);
  });
});

describe('migration failure modes', () => {
  it('fails closed on corrupt JSON without touching the file', async () => {
    const file = await tempFile();
    const original = '{not json';
    await writeFile(file, original, 'utf8');

    await assert.rejects(new TaskStore(file).init(), /not valid JSON/);
    assert.equal(await readFile(file, 'utf8'), original);
  });

  it('fails closed on a newer document version without touching the file', async () => {
    const file = await tempFile();
    const original = JSON.stringify({ version: 99, tasks: [] });
    await writeFile(file, original, 'utf8');

    await assert.rejects(new TaskStore(file).init(), /unsupported storage version 99/);
    assert.equal(await readFile(file, 'utf8'), original);
  });

  it('writes no backup when migration is refused', async () => {
    const file = await tempFile();
    await writeFile(file, JSON.stringify({ version: 99 }), 'utf8');

    await assert.rejects(new TaskStore(file).init());
    const entries = await readdir(path.dirname(file));
    assert.deepEqual(entries, ['tasks.json'], 'no backup and no temp file left behind');
  });

  it('rejects a legacy array containing a non-object entry', async () => {
    const { file } = await withLegacyFile(['nope']);
    await assert.rejects(new TaskStore(file).init(), /tasks\[0\] is not an object/);
  });

  it('rejects a v2 document whose collection is not an array', async () => {
    const file = await tempFile();
    await writeFile(file, JSON.stringify({ version: 2, tasks: [], goals: {} }), 'utf8');
    await assert.rejects(new TaskStore(file).init(), /goals must be an array/);
  });
});
