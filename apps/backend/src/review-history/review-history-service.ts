import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Model } from 'mongoose';
import {
  reviewOrchestrationExecutionSchema,
  type ReviewOrchestrationExecution,
} from '../agents/review-orchestration/review-orchestration-schema';
import {
  REVIEW_HISTORY_SCHEMA_VERSION,
  ReviewHistoryModel,
  type ReviewHistoryDocument,
} from '../models/review-history.model';
import { AppError } from '../utils/errors';

export const MAX_REVIEW_HISTORY_BATCH_SIZE = 50;
export const HISTORY_CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const REVIEW_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ReviewHistoryRecord
  extends Omit<ReviewHistoryDocument, 'execution' | 'createdAt' | 'updatedAt' | 'capabilityHash' | 'ownerUserId'> {
  execution: ReviewOrchestrationExecution;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredReviewHistoryRecord extends ReviewHistoryRecord {
  ownerUserId: string;
  capabilityHash: string;
}

export type NewReviewHistoryRecord = Omit<StoredReviewHistoryRecord, 'createdAt' | 'updatedAt'>;

export interface ReviewHistorySummary {
  reviewId: string;
  repository: { fullName: string };
  pullRequest: { number: number; title: string };
  status: 'complete' | 'partial' | 'failed';
  completedAt: Date;
  durationMs: number;
  findingCount: number;
}

export interface ReviewHistoryRepository {
  insert(record: NewReviewHistoryRecord): Promise<StoredReviewHistoryRecord>;
  findByReviewId(reviewId: string, ownerUserId: string): Promise<StoredReviewHistoryRecord | null>;
  findByReviewIds(reviewIds: string[], ownerUserId: string): Promise<StoredReviewHistoryRecord[]>;
  deleteByReviewIdAndCapabilityHash(
    reviewId: string,
    ownerUserId: string,
    capabilityHash: string,
  ): Promise<boolean>;
}

export interface SaveReviewHistoryInput {
  installationId: number;
  ownerUserId: string;
  execution: ReviewOrchestrationExecution;
  capability: string;
}

export interface ReviewHistorySaveResult {
  record: ReviewHistoryRecord;
  created: boolean;
}

export interface ReviewHistoryReference {
  reviewId: string;
  capability: string;
}

export class ReviewHistoryService {
  constructor(
    private readonly repository: ReviewHistoryRepository =
      new MongooseReviewHistoryRepository(ReviewHistoryModel),
  ) {}

  generateCapability(): string {
    return randomBytes(32).toString('base64url');
  }

  async save(input: SaveReviewHistoryInput): Promise<ReviewHistorySaveResult> {
    if (!isValidOwnerUserId(input.ownerUserId)) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');
    }
    if (!isValidCapability(input.capability)) {
      throw new AppError(
        400,
        'INVALID_REVIEW_HISTORY_CAPABILITY',
        'A valid review history capability is required',
      );
    }

    if (!Number.isSafeInteger(input.installationId) || input.installationId <= 0) {
      throw new AppError(400, 'INVALID_REVIEW_HISTORY_INPUT', 'Review history input is invalid');
    }

    const parsedExecution = reviewOrchestrationExecutionSchema.safeParse(input.execution);
    if (!parsedExecution.success) {
      throw new AppError(400, 'INVALID_REVIEW_HISTORY_INPUT', 'Review history input is invalid');
    }

    const execution = parsedExecution.data;
    const capabilityHash = hashCapability(input.capability);
    const record: NewReviewHistoryRecord = {
      reviewId: execution.reviewId,
      schemaVersion: REVIEW_HISTORY_SCHEMA_VERSION,
      installationId: input.installationId,
      ownerUserId: input.ownerUserId,
      repository: { fullName: execution.repository.fullName },
      pullRequest: {
        number: execution.pullRequest.number,
        title: execution.pullRequest.title,
      },
      status: execution.status,
      completedAt: new Date(Date.parse(execution.startedAt) + execution.durationMs),
      durationMs: execution.durationMs,
      findingCount: execution.findingCounts.consolidated,
      capabilityHash,
      execution,
    };

    try {
      const saved = await this.repository.insert(record);
      return { record: withoutCapabilityHash(saved), created: true };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;

      const existing = await this.repository.findByReviewId(
        execution.reviewId,
        input.ownerUserId,
      );
      if (!existing || !capabilityMatches(existing.capabilityHash, input.capability)) {
        throw reviewHistoryAccessError();
      }
      if (!isSameReview(existing, record)) {
        throw new AppError(
          409,
          'REVIEW_HISTORY_CONFLICT',
          'A different review history snapshot already exists',
        );
      }
      return { record: withoutCapabilityHash(existing), created: false };
    }
  }

  async get(
    ownerUserId: string,
    reviewId: string,
    capability: string | undefined,
  ): Promise<ReviewHistoryRecord> {
    if (!isValidOwnerUserId(ownerUserId)
      || !isValidReviewId(reviewId)
      || !isValidCapability(capability)) {
      throw reviewHistoryAccessError();
    }

    const record = await this.repository.findByReviewId(reviewId, ownerUserId);
    if (!record || !capabilityMatches(record.capabilityHash, capability)) {
      throw reviewHistoryAccessError();
    }
    return withoutCapabilityHash(record);
  }

  async lookupSummaries(
    ownerUserId: string,
    references: ReviewHistoryReference[],
  ): Promise<ReviewHistorySummary[]> {
    if (!isValidOwnerUserId(ownerUserId)) throw reviewHistoryAccessError();
    if (!Array.isArray(references)) {
      throw new AppError(400, 'INVALID_REVIEW_HISTORY_BATCH', 'Review history references are invalid');
    }
    if (references.length > MAX_REVIEW_HISTORY_BATCH_SIZE) {
      throw new AppError(413, 'REVIEW_HISTORY_BATCH_TOO_LARGE', 'Review history batch exceeds the maximum size');
    }
    if (references.length === 0) return [];
    if (references.some((reference) =>
      !reference
      || !isValidReviewId(reference.reviewId)
      || !isValidCapability(reference.capability))) {
      throw reviewHistoryAccessError();
    }

    const ids = [...new Set(references.map((reference) => reference.reviewId))];
    const records = await this.repository.findByReviewIds(ids, ownerUserId);
    const recordsById = new Map(records.map((record) => [record.reviewId, record]));
    const authorized = new Map<string, StoredReviewHistoryRecord>();

    for (const reference of references) {
      const record = recordsById.get(reference.reviewId);
      if (!record) continue;
      if (!capabilityMatches(record.capabilityHash, reference.capability)) {
        throw reviewHistoryAccessError();
      }
      authorized.set(record.reviewId, record);
    }

    return [...authorized.values()]
      .sort((left, right) => right.completedAt.getTime() - left.completedAt.getTime())
      .map(toSummary);
  }

  async delete(
    ownerUserId: string,
    reviewId: string,
    capability: string | undefined,
  ): Promise<void> {
    if (!isValidOwnerUserId(ownerUserId)
      || !isValidReviewId(reviewId)
      || !isValidCapability(capability)) {
      throw reviewHistoryAccessError();
    }

    const record = await this.repository.findByReviewId(reviewId, ownerUserId);
    if (!record || !capabilityMatches(record.capabilityHash, capability)) {
      throw reviewHistoryAccessError();
    }

    const deleted = await this.repository.deleteByReviewIdAndCapabilityHash(
      reviewId,
      ownerUserId,
      record.capabilityHash,
    );
    if (!deleted) throw reviewHistoryAccessError();
  }
}

class MongooseReviewHistoryRepository implements ReviewHistoryRepository {
  constructor(private readonly model: Model<ReviewHistoryDocument>) {}

  async insert(record: NewReviewHistoryRecord): Promise<StoredReviewHistoryRecord> {
    const document = await this.model.create(record);
    return toStoredRecord(document);
  }

  async findByReviewId(
    reviewId: string,
    ownerUserId: string,
  ): Promise<StoredReviewHistoryRecord | null> {
    const document = await this.model
      .findOne({ reviewId, ownerUserId })
      .select('+capabilityHash')
      .exec();
    return document ? toStoredRecord(document) : null;
  }

  async findByReviewIds(
    reviewIds: string[],
    ownerUserId: string,
  ): Promise<StoredReviewHistoryRecord[]> {
    const documents = await this.model
      .find({ reviewId: { $in: reviewIds }, ownerUserId })
      .select('+capabilityHash')
      .exec();
    return documents.map(toStoredRecord);
  }

  async deleteByReviewIdAndCapabilityHash(
    reviewId: string,
    ownerUserId: string,
    capabilityHash: string,
  ): Promise<boolean> {
    const result = await this.model.deleteOne({ reviewId, ownerUserId, capabilityHash }).exec();
    return result.deletedCount === 1;
  }
}

function toStoredRecord(document: ReviewHistoryDocument): StoredReviewHistoryRecord {
  return {
    reviewId: document.reviewId,
    schemaVersion: document.schemaVersion,
    installationId: document.installationId,
    ownerUserId: document.ownerUserId,
    repository: { fullName: document.repository.fullName },
    pullRequest: {
      number: document.pullRequest.number,
      title: document.pullRequest.title,
    },
    status: document.status,
    completedAt: document.completedAt,
    durationMs: document.durationMs,
    findingCount: document.findingCount,
    capabilityHash: document.capabilityHash,
    execution: document.execution,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function withoutCapabilityHash(record: StoredReviewHistoryRecord): ReviewHistoryRecord {
  const {
    capabilityHash: _capabilityHash,
    ownerUserId: _ownerUserId,
    ...publicRecord
  } = record;
  return publicRecord;
}

function toSummary(record: StoredReviewHistoryRecord): ReviewHistorySummary {
  return {
    reviewId: record.reviewId,
    repository: record.repository,
    pullRequest: record.pullRequest,
    status: record.status,
    completedAt: record.completedAt,
    durationMs: record.durationMs,
    findingCount: record.findingCount,
  };
}

function isSameReview(
  existing: StoredReviewHistoryRecord,
  proposed: NewReviewHistoryRecord,
): boolean {
  return existing.reviewId === proposed.reviewId
    && existing.schemaVersion === proposed.schemaVersion
    && existing.installationId === proposed.installationId
    && existing.ownerUserId === proposed.ownerUserId
    && existing.status === proposed.status
    && existing.completedAt.getTime() === proposed.completedAt.getTime()
    && existing.durationMs === proposed.durationMs
    && existing.findingCount === proposed.findingCount
    && existing.repository.fullName === proposed.repository.fullName
    && existing.pullRequest.number === proposed.pullRequest.number
    && existing.pullRequest.title === proposed.pullRequest.title
    && isDeepStrictEqual(existing.execution, proposed.execution);
}

function hashCapability(capability: string): string {
  return createHash('sha256').update(capability).digest('hex');
}

function capabilityMatches(expectedHash: string, capability: string): boolean {
  const expected = Buffer.from(expectedHash, 'hex');
  const provided = Buffer.from(hashCapability(capability), 'hex');
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

function isValidCapability(value: unknown): value is string {
  return typeof value === 'string' && HISTORY_CAPABILITY_PATTERN.test(value);
}

function isValidOwnerUserId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function isValidReviewId(value: unknown): value is string {
  return typeof value === 'string' && REVIEW_ID_PATTERN.test(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: number }).code === 11000;
}

function reviewHistoryAccessError(): AppError {
  return new AppError(
    404,
    'REVIEW_HISTORY_NOT_FOUND',
    'Review history record not found or capability is invalid',
  );
}
