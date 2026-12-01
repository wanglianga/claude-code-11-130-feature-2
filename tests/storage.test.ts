import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildRectangleDoc } from '../src/core/scenarios';
import { deserializeDoc, serializeDoc } from '../src/core/serialize';
import { f } from '../src/core/fraction';
import {
  StaleWriteError,
  deleteProject,
  getProject,
  listProjects,
  resetConnectionForTests,
  saveProjectCAS,
} from '../src/store/db';

function recordOf(name: string) {
  const doc = buildRectangleDoc();
  const payload = serializeDoc({ ...doc, id: `proj-${name}`, name });
  return {
    id: payload.id,
    name: payload.name,
    updatedAt: payload.updatedAt,
    payload,
  };
}

async function wipe(): Promise<void> {
  resetConnectionForTests();
  const dbs = await indexedDB.databases();
  await Promise.all(
    dbs.map(
      (d) =>
        new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(d.name as string);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        }),
    ),
  );
}

describe('IndexedDB project store', () => {
  beforeEach(async () => {
    await wipe();
  });

  it('creates, lists and reloads a project with exact rationals intact', async () => {
    const rec = recordOf('one');
    const saved = await saveProjectCAS(rec, -1);
    expect(saved.revision).toBe(1);
    const loaded = await getProject(rec.id);
    expect(loaded).toBeTruthy();
    const doc = deserializeDoc(loaded!.payload);
    expect(doc.points.find((p) => p.id === 'B')!.x.eq(f('4'))).toBe(true);
    expect(doc.constraints.length).toBe(6);
    const listed = await listProjects();
    expect(listed.map((p) => p.id)).toContain(rec.id);
  });

  it('rejects a stale concurrent write with a compare-and-swap error', async () => {
    const rec = recordOf('cas');
    const first = await saveProjectCAS(rec, -1);
    const second = await saveProjectCAS({ ...rec, name: 'newer' }, first.revision);
    expect(second.revision).toBe(2);
    // A stale writer that still believes revision 1 is current must fail.
    await expect(saveProjectCAS({ ...rec, name: 'stale' }, first.revision)).rejects.toBeInstanceOf(
      StaleWriteError,
    );
    const loaded = await getProject(rec.id);
    expect(loaded!.name).toBe('newer');
  });

  it('treats a first save as failing when a project already exists', async () => {
    const rec = recordOf('dup');
    await saveProjectCAS(rec, -1);
    await expect(saveProjectCAS(rec, -1)).rejects.toBeInstanceOf(StaleWriteError);
  });

  it('deletes projects', async () => {
    const rec = recordOf('del');
    await saveProjectCAS(rec, -1);
    await deleteProject(rec.id);
    expect(await getProject(rec.id)).toBeUndefined();
  });
});
