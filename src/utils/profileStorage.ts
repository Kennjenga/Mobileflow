export interface ProfileStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}
const queues = new WeakMap<ProfileStorage, ProfileStorage>();
/** All profile keys share one Memento object: avoid overlapping whole-object writes. */
export function serializedProfileStorage(storage: ProfileStorage): ProfileStorage {
  const existing = queues.get(storage); if (existing) return existing;
  let pending: Promise<void> = Promise.resolve();
  const result: ProfileStorage = {
    get: <T>(key: string) => storage.get<T>(key),
    update: (key, value) => {
      const snapshot = value === undefined ? undefined : structuredClone(value);
      const operation = pending.then(() => storage.update(key, snapshot));
      pending = operation.catch(() => {}); return operation;
    }
  };
  queues.set(storage, result); return result;
}
