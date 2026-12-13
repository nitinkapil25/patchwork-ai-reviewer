import { z } from 'zod';

const accountSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().trim().min(1),
  type: z.enum(['Organization', 'User', 'Bot']),
});

export const installationWebhookSchema = z.object({
  action: z.string().trim().min(1),
  installation: z.object({
    id: z.number().int().positive(),
    account: accountSchema,
    repository_selection: z.enum(['all', 'selected']),
    app_slug: z.string().trim().min(1).optional(),
    suspended_at: z.string().datetime({ offset: true }).nullable().optional(),
    permissions: z.record(z.string(), z.string()).optional(),
    events: z.array(z.string()).optional(),
  }),
});

export const installationRepositoriesWebhookSchema = z.object({
  action: z.enum(['added', 'removed']),
  installation: z.object({ id: z.number().int().positive() }),
  repositories_added: z.array(z.object({ id: z.number().int().positive() })).default([]),
  repositories_removed: z.array(z.object({ id: z.number().int().positive() })).default([]),
});
