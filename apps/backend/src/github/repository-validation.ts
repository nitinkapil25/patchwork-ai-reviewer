import { z } from 'zod';

export const repositoryPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(30),
  q: z.string().trim().max(100).optional().transform((value) => value || undefined),
  visibility: z.enum(['all', 'public', 'private', 'internal']).default('all'),
});

export const repositoryMetadataSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1),
  full_name: z.string().trim().min(1),
  owner: z.object({
    id: z.number().int().positive(),
    login: z.string().trim().min(1),
    type: z.enum(['Organization', 'User', 'Bot']),
  }),
  description: z.string().nullable(),
  default_branch: z.string().nullable().optional(),
  visibility: z.enum(['public', 'private', 'internal']).optional(),
  private: z.boolean().optional(),
  url: z.string().trim().min(1),
  html_url: z.string().trim().min(1),
  language: z.string().nullable(),
  fork: z.boolean(),
  archived: z.boolean(),
  permissions: z.record(z.string(), z.boolean()).optional(),
});
