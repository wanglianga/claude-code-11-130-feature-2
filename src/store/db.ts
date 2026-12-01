import type { SerializedProject } from '../core/serialize';

/**
 * Minimal IndexedDB wrapper: one database, two stores.
 *   projects — full serialised project snapshots, keyed by project id
 *   session  — small key/value state (active project, camera, draft)
 *
 * A version token guards against stale async results: an autosave that
 * started before a newer edit must not overwrite the newer state.
 */

const DB_NAME = 'parametric-sketchpad';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_SESSION = 'session';

export interface StoredProject {
  id: string;
  name: string;
  updatedAt: string;
  savedAt: string;
  revision: number;
  payload: SerializedProject;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) return Promise.reject(new Error('当前环境不支持 IndexedDB'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const store = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'));
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'));
  });
}

export async function isStorageAvailable(): Promise<boolean> {
  return hasIndexedDb();
}

export async function listProjects(): Promise<StoredProject[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_PROJECTS, 'readonly');
  const store = tx.objectStore(STORE_PROJECTS);
  const all = await requestToPromise(store.getAll() as IDBRequest<StoredProject[]>);
  await txDone(tx);
  return all.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function getProject(id: string): Promise<StoredProject | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_PROJECTS, 'readonly');
  const store = tx.objectStore(STORE_PROJECTS);
  const found = await requestToPromise(store.get(id) as IDBRequest<StoredProject | undefined>);
  await txDone(tx);
  return found;
}

/**
 * Compare-and-swap save. `expectedRevision` must equal the revision currently
 * in the database (or -1 to mean "must not exist"); otherwise the save is
 * refused so a late async result cannot clobber newer work.
 */
export async function saveProjectCAS(
  record: Omit<StoredProject, 'revision' | 'savedAt'>,
  expectedRevision: number,
): Promise<StoredProject> {
  const db = await openDb();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  const store = tx.objectStore(STORE_PROJECTS);
  const current = await requestToPromise(store.get(record.id) as IDBRequest<StoredProject | undefined>);
  const currentRevision = current ? current.revision : -1;
  if (currentRevision !== expectedRevision) {
    tx.abort();
    throw new StaleWriteError(
      `保存被拒绝：工程已被更新（期望版本 ${expectedRevision}，当前 ${currentRevision}）`,
    );
  }
  const next: StoredProject = {
    ...record,
    revision: current ? current.revision + 1 : 1,
    savedAt: new Date().toISOString(),
  };
  store.put(next);
  await txDone(tx);
  return next;
}

export class StaleWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleWriteError';
  }
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  tx.objectStore(STORE_PROJECTS).delete(id);
  await txDone(tx);
  const session = await getSessionState();
  if (session && session.activeProjectId === id) {
    await setSessionState({ activeProjectId: null });
  }
}

export interface SessionState {
  key: 'app';
  activeProjectId: string | null;
  camera?: { originX: number; originY: number; scale: number };
  savedAt: string;
}

export async function getSessionState(): Promise<SessionState | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSION, 'readonly');
  const store = tx.objectStore(STORE_SESSION);
  const found = await requestToPromise(store.get('app') as IDBRequest<SessionState | undefined>);
  await txDone(tx);
  return found;
}

export async function setSessionState(
  state: Omit<SessionState, 'key' | 'savedAt'> & { savedAt?: string },
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSION, 'readwrite');
  const record: SessionState = {
    key: 'app',
    activeProjectId: state.activeProjectId,
    camera: state.camera,
    savedAt: state.savedAt ?? new Date().toISOString(),
  };
  tx.objectStore(STORE_SESSION).put(record);
  await txDone(tx);
}

/** Test hook: drop the cached connection (e.g. after fake-indexeddb reset). */
export function resetConnectionForTests(): void {
  dbPromise = null;
}
