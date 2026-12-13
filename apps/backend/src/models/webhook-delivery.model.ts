import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';

const webhookDeliverySchema = new Schema(
  {
    deliveryId: { type: String, required: true, immutable: true, trim: true },
    event: { type: String, required: true, trim: true },
    action: { type: String, trim: true },
    installationId: { type: Number },
    status: {
      type: String,
      required: true,
      enum: ['received', 'processing', 'processed', 'ignored', 'failed'],
    },
    errorCode: { type: String, trim: true },
    retryable: { type: Boolean, required: true, default: true },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    processingToken: { type: String, select: false },
    leaseExpiresAt: { type: Date },
    expiresAt: { type: Date },
  },
  { timestamps: true, collection: 'github_webhook_deliveries' },
);

// Keep MongoDB's stable key-derived name so databases created by the prior
// field-level unique index (deliveryId_1) can start without an index-name conflict.
webhookDeliverySchema.index({ deliveryId: 1 }, { unique: true });
webhookDeliverySchema.index({ installationId: 1, createdAt: -1 });
webhookDeliverySchema.index({ status: 1, createdAt: -1 });
webhookDeliverySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'github_webhook_delivery_retention_ttl' });

export type WebhookDeliveryDocument = InferSchemaType<typeof webhookDeliverySchema>;

export const WebhookDeliveryModel: Model<WebhookDeliveryDocument> =
  mongoose.models.WebhookDelivery as Model<WebhookDeliveryDocument>
  ?? mongoose.model<WebhookDeliveryDocument>('WebhookDelivery', webhookDeliverySchema);
