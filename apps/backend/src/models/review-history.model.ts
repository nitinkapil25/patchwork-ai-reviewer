import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';
import {
  reviewOrchestrationExecutionSchema,
  type ReviewOrchestrationExecution,
} from '../agents/review-orchestration/review-orchestration-schema';

export const REVIEW_HISTORY_SCHEMA_VERSION = 2;
export const MAX_REVIEW_HISTORY_DOCUMENT_BYTES = 8 * 1024 * 1024;

const repositorySchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 201 },
  },
  { _id: false, strict: 'throw' },
);

const pullRequestSchema = new Schema(
  {
    number: { type: Number, required: true, min: 1, max: 2147483647 },
    title: { type: String, required: true },
  },
  { _id: false, strict: 'throw' },
);

const reviewHistorySchema = new Schema(
  {
    reviewId: {
      type: String,
      required: true,
      immutable: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    schemaVersion: {
      type: Number,
      required: true,
      immutable: true,
      enum: [REVIEW_HISTORY_SCHEMA_VERSION],
      default: REVIEW_HISTORY_SCHEMA_VERSION,
    },
    installationId: { type: Number, required: true, immutable: true, min: 1 },
    ownerUserId: { type: String, required: true, immutable: true, minlength: 1, maxlength: 128 },
    repository: { type: repositorySchema, required: true },
    pullRequest: { type: pullRequestSchema, required: true },
    status: {
      type: String,
      required: true,
      enum: ['complete', 'partial', 'failed'],
      immutable: true,
    },
    completedAt: { type: Date, required: true, immutable: true },
    durationMs: { type: Number, required: true, min: 0, immutable: true },
    findingCount: { type: Number, required: true, min: 0, immutable: true },
    capabilityHash: {
      type: String,
      required: true,
      immutable: true,
      select: false,
      match: /^[a-f0-9]{64}$/,
    },
    execution: { type: Schema.Types.Mixed, required: true, immutable: true },
  },
  {
    timestamps: true,
    collection: 'review_history',
    strict: 'throw',
    versionKey: false,
  },
);

reviewHistorySchema.index(
  { reviewId: 1 },
  { unique: true, name: 'review_history_review_id_unique' },
);
reviewHistorySchema.pre('validate', function validateReviewHistory() {
  const parsedExecution = reviewOrchestrationExecutionSchema.safeParse(this.execution);
  if (!parsedExecution.success) {
    this.invalidate('execution', 'Execution must match the strict review execution schema');
    return;
  }

  const execution = parsedExecution.data;
  if (execution.reviewId !== this.reviewId
    || execution.status !== this.status
    || execution.durationMs !== this.durationMs
    || execution.repository.fullName !== this.repository?.fullName
    || execution.pullRequest.number !== this.pullRequest?.number
    || execution.pullRequest.title !== this.pullRequest?.title
    || execution.findingCounts.consolidated !== this.findingCount) {
    this.invalidate('execution', 'Review history metadata must match its execution snapshot');
    return;
  }

  this.execution = execution satisfies ReviewOrchestrationExecution;
  const documentSize = mongoose.mongo.BSON.calculateObjectSize(
    this.toObject({ depopulate: true, flattenMaps: true }),
  );
  if (documentSize > MAX_REVIEW_HISTORY_DOCUMENT_BYTES) {
    this.invalidate(
      'execution',
      `Review history document exceeds the ${MAX_REVIEW_HISTORY_DOCUMENT_BYTES}-byte limit`,
    );
  }
});

export type ReviewHistoryDocument = InferSchemaType<typeof reviewHistorySchema>;

export const ReviewHistoryModel: Model<ReviewHistoryDocument> =
  mongoose.models.ReviewHistory as Model<ReviewHistoryDocument>
  ?? mongoose.model<ReviewHistoryDocument>('ReviewHistory', reviewHistorySchema);
