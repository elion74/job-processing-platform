import { describe, expect, it } from 'vitest';
import {
  createJobBodySchema,
  jobIdParamSchema,
  listJobsQuerySchema,
} from '../src/api/schemas/job.schema.js';

describe('job API schemas', () => {
  it('maps named and numeric priorities and applies defaults', () => {
    expect(createJobBodySchema.parse({ type: 'code-analysis' })).toEqual({
      type: 'code-analysis',
      payload: {},
      priority: 5,
    });

    expect(createJobBodySchema.parse({ type: 'code-analysis', priority: 'high' }).priority).toBe(1);
    expect(createJobBodySchema.parse({ type: 'code-analysis', priority: 'low' }).priority).toBe(10);
    expect(createJobBodySchema.parse({ type: 'code-analysis', priority: 3 }).priority).toBe(3);
  });

  it('rejects invalid create job input', () => {
    expect(createJobBodySchema.safeParse({ type: '' }).success).toBe(false);
    expect(createJobBodySchema.safeParse({ type: 'code-analysis', priority: 99 }).success).toBe(
      false,
    );
    expect(createJobBodySchema.safeParse({ type: 'code-analysis', timeoutMs: 10 }).success).toBe(
      false,
    );
  });

  it('validates list query filters and pagination', () => {
    expect(listJobsQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(listJobsQuerySchema.parse({ status: 'queued', limit: '10', offset: '5' })).toEqual({
      status: 'queued',
      limit: 10,
      offset: 5,
    });
    expect(listJobsQuerySchema.safeParse({ status: 'invalid' }).success).toBe(false);
    expect(listJobsQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
  });

  it('validates job UUID param', () => {
    expect(
      jobIdParamSchema.safeParse({ id: '550e8400-e29b-41d4-a716-446655440000' }).success,
    ).toBe(true);
    expect(jobIdParamSchema.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
  });
});
