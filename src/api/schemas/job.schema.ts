import { z } from 'zod';

const PRIORITY_MAP = {
  high: 1,
  normal: 5,
  low: 10,
} as const;

const JOB_STATUSES = [
  'pending',
  'scheduled',
  'queued',
  'active',
  'completed',
  'failed',
  'cancelled',
] as const;

const prioritySchema = z
  .union([z.enum(['high', 'normal', 'low']), z.number().int().min(1).max(10)])
  .default('normal')
  .transform((value) => (typeof value === 'number' ? value : PRIORITY_MAP[value]));

export const createJobBodySchema = z.object({
  type: z.string().trim().min(1).max(100),
  payload: z.record(z.unknown()).default({}),
  priority: prioritySchema,
  maxAttempts: z.number().int().min(1).max(20).optional(),
  timeoutMs: z.number().int().min(100).max(3_600_000).optional(),
  scheduledAt: z.coerce.date().optional(),
  idempotencyKey: z.string().trim().min(1).max(255).optional(),
});

export const listJobsQuerySchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  type: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const jobIdParamSchema = z.object({
  id: z.string().uuid(),
});
