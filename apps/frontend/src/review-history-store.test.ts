import { describe, expect, it } from 'vitest';
import {
  IndexedDbReviewHistoryStore,
  ReviewHistoryStorageError,
  type ReviewHistoryReference,
} from './review-history-store';

const reference: ReviewHistoryReference = {
  reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
  capability: 'C'.repeat(43),
};

describe('IndexedDbReviewHistoryStore', () => {
  it('persists references so a newly-created store can read them', async () => {
    const indexedDb = new MemoryIndexedDbFactory();
    const firstPageStore = new IndexedDbReviewHistoryStore(indexedDb as unknown as IDBFactory);

    await firstPageStore.put(reference);

    const reloadedPageStore = new IndexedDbReviewHistoryStore(indexedDb as unknown as IDBFactory);
    await expect(reloadedPageStore.get(reference.reviewId)).resolves.toEqual(reference);
    await expect(reloadedPageStore.getAll()).resolves.toEqual([reference]);
  });

  it('rejects malformed or unavailable IndexedDB credentials without saving them', async () => {
    const store = new IndexedDbReviewHistoryStore(new MemoryIndexedDbFactory() as unknown as IDBFactory);

    await expect(store.put({
      reviewId: reference.reviewId,
      capability: 'not-a-capability',
    })).rejects.toBeInstanceOf(ReviewHistoryStorageError);
    await expect(new IndexedDbReviewHistoryStore(undefined).getAll())
      .rejects.toMatchObject({ name: 'ReviewHistoryStorageError' });
  });

  it('removes only the requested review reference', async () => {
    const indexedDb = new MemoryIndexedDbFactory();
    const store = new IndexedDbReviewHistoryStore(indexedDb as unknown as IDBFactory);
    const otherReference = {
      reviewId: '11234567-89ab-4cde-8fab-0123456789ab',
      capability: 'D'.repeat(43),
    };
    await store.put(reference);
    await store.put(otherReference);

    await store.delete(reference.reviewId);

    await expect(store.get(reference.reviewId)).resolves.toBeUndefined();
    await expect(store.getAll()).resolves.toEqual([otherReference]);
  });
});

type StoredValue = { reviewId: string; capability: string };

class MemoryIndexedDbFactory {
  private readonly databases = new Map<string, Map<string, Map<string, StoredValue>>>();

  open(name: string): IDBOpenDBRequest {
    const request = new FakeOpenRequest();
    queueMicrotask(() => {
      let stores = this.databases.get(name);
      const needsUpgrade = stores === undefined;
      if (!stores) {
        stores = new Map();
        this.databases.set(name, stores);
      }

      const database = new FakeDatabase(stores);
      request.result = database as unknown as IDBDatabase;
      if (needsUpgrade) request.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
      request.onsuccess?.(new Event('success'));
    });
    return request as unknown as IDBOpenDBRequest;
  }
}

class FakeOpenRequest {
  result!: IDBDatabase;
  onupgradeneeded: ((event: IDBVersionChangeEvent) => void) | null = null;
  onsuccess: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onblocked: ((event: Event) => void) | null = null;
}

class FakeDatabase {
  readonly objectStoreNames: DOMStringList = {
    contains: (name: string) => this.stores.has(name),
  } as DOMStringList;
  onversionchange: ((event: IDBVersionChangeEvent) => void) | null = null;

  constructor(private readonly stores: Map<string, Map<string, StoredValue>>) {}

  createObjectStore(name: string): IDBObjectStore {
    this.stores.set(name, new Map());
    return {} as IDBObjectStore;
  }

  transaction(name: string): IDBTransaction {
    const values = this.stores.get(name);
    if (!values) throw new Error('Missing object store');
    return new FakeTransaction(values) as unknown as IDBTransaction;
  }

  close(): void {}
}

class FakeTransaction {
  oncomplete: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onabort: ((event: Event) => void) | null = null;

  constructor(private readonly values: Map<string, StoredValue>) {
    setTimeout(() => this.oncomplete?.(new Event('complete')), 0);
  }

  objectStore(): IDBObjectStore {
    return new FakeObjectStore(this.values) as unknown as IDBObjectStore;
  }
}

class FakeObjectStore {
  constructor(private readonly values: Map<string, StoredValue>) {}

  put(value: StoredValue): IDBRequest<IDBValidKey> {
    return this.request<IDBValidKey>(() => {
      this.values.set(value.reviewId, { ...value });
      return value.reviewId;
    });
  }

  get(reviewId: string): IDBRequest<StoredValue | undefined> {
    return this.request(() => {
      const value = this.values.get(reviewId);
      return value ? { ...value } : undefined;
    });
  }

  getAll(): IDBRequest<StoredValue[]> {
    return this.request(() => [...this.values.values()].map((value) => ({ ...value })));
  }

  delete(reviewId: string): IDBRequest<undefined> {
    return this.request(() => {
      this.values.delete(reviewId);
      return undefined;
    });
  }

  private request<TResult>(getResult: () => TResult): IDBRequest<TResult> {
    const request = new FakeRequest<TResult>();
    queueMicrotask(() => {
      request.result = getResult();
      request.onsuccess?.(new Event('success'));
    });
    return request as unknown as IDBRequest<TResult>;
  }
}

class FakeRequest<TResult> {
  result!: TResult;
  onsuccess: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
}
