import { z } from 'zod';

const reviewHistoryReferenceSchema = z.object({
  reviewId: z.string().uuid(),
  capability: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();

export type ReviewHistoryReference = z.infer<typeof reviewHistoryReferenceSchema>;

export interface ReviewHistoryStore {
  getAll(): Promise<ReviewHistoryReference[]>;
  get(reviewId: string): Promise<ReviewHistoryReference | undefined>;
  put(reference: ReviewHistoryReference): Promise<void>;
  delete(reviewId: string): Promise<void>;
}

export class ReviewHistoryStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewHistoryStorageError';
  }
}

const DATABASE_NAME = 'ai-pr-reviewer-history';
const DATABASE_VERSION = 1;
const OBJECT_STORE_NAME = 'review-capabilities';

export class IndexedDbReviewHistoryStore implements ReviewHistoryStore {
  private databasePromise: Promise<IDBDatabase> | undefined;

  constructor(
    private readonly indexedDb: IDBFactory | undefined =
      typeof indexedDB === 'undefined' ? undefined : indexedDB,
  ) {}

  async getAll(): Promise<ReviewHistoryReference[]> {
    const stored = await this.runTransaction<unknown[]>('readonly', (store) => store.getAll());
    const parsed = z.array(reviewHistoryReferenceSchema).safeParse(stored);
    if (!parsed.success) {
      throw new ReviewHistoryStorageError('Stored review-history references are invalid.');
    }
    return parsed.data;
  }

  async get(reviewId: string): Promise<ReviewHistoryReference | undefined> {
    if (!z.string().uuid().safeParse(reviewId).success) {
      throw new ReviewHistoryStorageError('Review-history reference is invalid.');
    }
    const stored = await this.runTransaction<unknown>('readonly', (store) => store.get(reviewId));
    if (stored === undefined) return undefined;
    const parsed = reviewHistoryReferenceSchema.safeParse(stored);
    if (!parsed.success) {
      throw new ReviewHistoryStorageError('Stored review-history reference is invalid.');
    }
    return parsed.data;
  }

  async put(reference: ReviewHistoryReference): Promise<void> {
    const parsed = reviewHistoryReferenceSchema.safeParse(reference);
    if (!parsed.success) {
      throw new ReviewHistoryStorageError('Review-history reference is invalid.');
    }
    await this.runTransaction<IDBValidKey>('readwrite', (store) => store.put(parsed.data));
  }

  async delete(reviewId: string): Promise<void> {
    if (!z.string().uuid().safeParse(reviewId).success) {
      throw new ReviewHistoryStorageError('Review-history reference is invalid.');
    }
    await this.runTransaction<undefined>('readwrite', (store) => store.delete(reviewId));
  }

  private async runTransaction<TResult>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<TResult>,
  ): Promise<TResult> {
    const database = await this.openDatabase();
    return new Promise<TResult>((resolve, reject) => {
      let requestResult: TResult;
      let requestCompleted = false;
      let transaction: IDBTransaction;

      try {
        transaction = database.transaction(OBJECT_STORE_NAME, mode);
        const request = operation(transaction.objectStore(OBJECT_STORE_NAME));
        request.onsuccess = () => {
          requestResult = request.result;
          requestCompleted = true;
        };
        request.onerror = () => reject(new ReviewHistoryStorageError(
          'Review-history storage is unavailable.',
        ));
        transaction.oncomplete = () => {
          if (!requestCompleted) {
            reject(new ReviewHistoryStorageError('Review-history storage did not complete.'));
            return;
          }
          resolve(requestResult);
        };
        transaction.onerror = () => reject(new ReviewHistoryStorageError(
          'Review-history storage is unavailable.',
        ));
        transaction.onabort = () => reject(new ReviewHistoryStorageError(
          'Review-history storage was interrupted.',
        ));
      } catch {
        reject(new ReviewHistoryStorageError('Review-history storage is unavailable.'));
      }
    });
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (this.databasePromise) return this.databasePromise;
    if (!this.indexedDb) {
      return Promise.reject(new ReviewHistoryStorageError('IndexedDB is unavailable.'));
    }

    this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = this.indexedDb!.open(DATABASE_NAME, DATABASE_VERSION);
      } catch {
        reject(new ReviewHistoryStorageError('IndexedDB is unavailable.'));
        return;
      }

      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(OBJECT_STORE_NAME)) {
          database.createObjectStore(OBJECT_STORE_NAME, { keyPath: 'reviewId' });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          this.databasePromise = undefined;
        };
        resolve(database);
      };
      request.onerror = () => reject(new ReviewHistoryStorageError('IndexedDB is unavailable.'));
      request.onblocked = () => reject(new ReviewHistoryStorageError('IndexedDB is unavailable.'));
    }).catch((error: unknown) => {
      this.databasePromise = undefined;
      if (error instanceof ReviewHistoryStorageError) throw error;
      throw new ReviewHistoryStorageError('IndexedDB is unavailable.');
    });

    return this.databasePromise;
  }
}
