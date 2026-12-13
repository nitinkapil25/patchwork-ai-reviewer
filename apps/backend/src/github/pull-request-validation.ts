import { z } from 'zod';

export const pullRequestListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(30),
  state: z.enum(['open', 'closed', 'all']).default('open'),
  sort: z.enum(['created', 'updated', 'popularity', 'long-running']).default('created'),
  direction: z.enum(['asc', 'desc']).default('desc'),
});

export const pullRequestFilesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(30),
});

const userSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().trim().min(1),
  type: z.string().nullable().optional(),
});

export const pullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(['open', 'closed']),
  user: userSchema.nullable(),
  head: z.object({
    ref: z.string().min(1),
    sha: z.string().min(1),
  }),
  base: z.object({
    ref: z.string().min(1),
    sha: z.string().min(1),
  }),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
  closed_at: z.string().datetime({ offset: true }).nullable(),
  merged_at: z.string().datetime({ offset: true }).nullable(),
  draft: z.boolean().optional(),
  merged: z.boolean().optional(),
  mergeable: z.boolean().nullable().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changed_files: z.number().int().nonnegative().optional(),
  html_url: z.string().url(),
  labels: z.array(z.object({
    name: z.string(),
    color: z.string().nullable().optional(),
  })),
  assignees: z.array(userSchema).optional(),
});

export const pullRequestFileSchema = z.object({
  filename: z.string().min(1).max(4096),
  previous_filename: z.string().min(1).max(4096).optional(),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changes: z.number().int().nonnegative(),
  sha: z.string().min(1).nullable().optional(),
  contents_url: z.string().url().nullable().optional(),
  raw_url: z.string().url().nullable().optional(),
  patch: z.string().nullable().optional(),
});
