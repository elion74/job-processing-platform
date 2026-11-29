import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDefaultJobRegistry } from '../src/core/handlers/index.js';
import {
  DuplicateJobTypeError,
  InvalidJobPayloadError,
  JobTypeRegistry,
  UnknownJobTypeError,
} from '../src/core/job-registry.js';

describe('JobTypeRegistry', () => {
  it('registers a typed handler, validates payload, and executes it', async () => {
    const registry = new JobTypeRegistry().register({
      type: 'echo',
      description: 'Echoes text',
      schema: z.object({ text: z.string().min(1), repeat: z.number().int().min(1).default(1) }),
      defaultTimeoutMs: 5_000,
      defaultMaxAttempts: 2,
      execute: async (payload) => ({ output: payload.text.repeat(payload.repeat) }),
    });

    expect(registry.has('echo')).toBe(true);
    expect(registry.list()).toEqual([
      {
        type: 'echo',
        description: 'Echoes text',
        defaultTimeoutMs: 5_000,
        defaultMaxAttempts: 2,
      },
    ]);

    const result = await registry.execute(
      'echo',
      { text: 'hi', repeat: 3 },
      { jobId: 'job-1', type: 'echo', attempt: 1 },
    );

    expect(result).toEqual({ output: 'hihihi' });
  });

  it('rejects duplicate job type registration', () => {
    const registry = new JobTypeRegistry().register({
      type: 'demo',
      description: 'Demo',
      schema: z.object({}),
      execute: async () => ({}),
    });

    expect(() =>
      registry.register({
        type: 'demo',
        description: 'Duplicate',
        schema: z.object({}),
        execute: async () => ({}),
      }),
    ).toThrow(DuplicateJobTypeError);
  });

  it('rejects unknown job types cleanly on validate and execute', async () => {
    const registry = new JobTypeRegistry();

    expect(() => registry.validatePayload('missing', {})).toThrow(UnknownJobTypeError);

    await expect(
      registry.execute('missing', {}, { jobId: 'job-1', type: 'missing', attempt: 1 }),
    ).rejects.toThrow(UnknownJobTypeError);
  });

  it('rejects invalid payloads with structured issues before execution', async () => {
    const executeSpy = vi.fn(async () => ({ ok: true }));
    const registry = new JobTypeRegistry().register({
      type: 'strict',
      description: 'Strict schema',
      schema: z.object({ count: z.number().int().positive() }),
      execute: executeSpy,
    });

    await expect(
      registry.execute('strict', { count: -1 }, { jobId: 'job-1', type: 'strict', attempt: 1 }),
    ).rejects.toThrow(InvalidJobPayloadError);

    expect(executeSpy).not.toHaveBeenCalled();
  });
});

describe('Default reference handlers', () => {
  const registry = createDefaultJobRegistry();

  it('registers code-analysis, data-processing and fibonacci handlers', () => {
    expect(registry.list().map((item) => item.type)).toEqual([
      'code-analysis',
      'data-processing',
      'fibonacci',
    ]);
  });

  it('executes code-analysis handler and reports findings and progress', async () => {
    const progressUpdates: number[] = [];

    const result = await registry.execute(
      'code-analysis',
      {
        repository: 'acme/service',
        files: [
          {
            path: 'src/auth.ts',
            content: 'const API_KEY = "hardcoded";\n// TODO: rotate key\nexport const ok = true;',
          },
        ],
      },
      {
        jobId: 'job-ca-1',
        type: 'code-analysis',
        attempt: 1,
        reportProgress: (p) => {
          progressUpdates.push(p);
        },
      },
    );

    expect(result.repository).toBe('acme/service');
    expect(result.summary).toEqual({
      filesScanned: 1,
      totalLines: 3,
      warnings: 2,
    });
    expect(progressUpdates).toEqual([100]);
  });

  it('executes data-processing handler with deduplication, filtering and aggregation', async () => {
    const result = await registry.execute(
      'data-processing',
      {
        records: [
          { id: '1', group: 'EU', value: 100 },
          { id: '1', group: 'EU', value: 100 },
          { id: '2', group: 'EU', value: 200 },
          { id: '3', group: 'US', value: 10 },
        ],
        deduplicate: true,
        minValue: 50,
      },
      { jobId: 'job-dp-1', type: 'data-processing', attempt: 1 },
    );

    expect(result).toEqual({
      inputCount: 4,
      duplicatesRemoved: 1,
      processedCount: 2,
      aggregates: {
        EU: { count: 2, sum: 300, avg: 150 },
      },
    });
  });

  it('executes fibonacci handler and rejects out-of-range inputs', async () => {
    const result = await registry.execute(
      'fibonacci',
      { n: 10 },
      { jobId: 'job-fib-1', type: 'fibonacci', attempt: 1 },
    );
    expect(result).toEqual({ n: 10, value: 55 });

    await expect(
      registry.execute('fibonacci', { n: -5 }, { jobId: 'job-fib-2', type: 'fibonacci', attempt: 1 }),
    ).rejects.toThrow(InvalidJobPayloadError);
  });
});
