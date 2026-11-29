import { z } from 'zod';
import type { JobTypeDefinition } from '../job-registry.js';

const fibonacciPayloadSchema = z.object({
  n: z.number().int().min(0).max(78),
});

export type FibonacciPayload = z.infer<typeof fibonacciPayloadSchema>;

export const fibonacciHandler: JobTypeDefinition<FibonacciPayload> = {
  type: 'fibonacci',
  description: 'Computes the n-th Fibonacci number (0..78)',
  schema: fibonacciPayloadSchema,
  defaultTimeoutMs: 10_000,
  defaultMaxAttempts: 2,
  async execute(payload, ctx) {
    if (payload.n <= 1) {
      await ctx.reportProgress?.(100);
      return { n: payload.n, value: payload.n };
    }

    let prev = 0;
    let curr = 1;
    for (let i = 2; i <= payload.n; i += 1) {
      if (ctx.signal?.aborted) {
        throw new Error('Job aborted');
      }
      const next = prev + curr;
      prev = curr;
      curr = next;
    }

    await ctx.reportProgress?.(100);
    return { n: payload.n, value: curr };
  },
};
