import { z } from 'zod';
import type { JobTypeDefinition } from '../job-registry.js';

const dataProcessingPayloadSchema = z.object({
  records: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        group: z.string().trim().min(1),
        value: z.number().finite(),
      }),
    )
    .min(1),
  deduplicate: z.boolean().default(true),
  minValue: z.number().finite().optional(),
});

export type DataProcessingPayload = z.infer<typeof dataProcessingPayloadSchema>;

export const dataProcessingHandler: JobTypeDefinition<DataProcessingPayload> = {
  type: 'data-processing',
  description: 'Batch deduplication, filtering and aggregation by group',
  schema: dataProcessingPayloadSchema,
  defaultTimeoutMs: 30_000,
  defaultMaxAttempts: 3,
  async execute(payload, ctx) {
    const seen = new Set<string>();
    const groupTotals = new Map<string, { count: number; sum: number }>();

    let duplicatesRemoved = 0;
    let processedCount = 0;

    for (let i = 0; i < payload.records.length; i += 1) {
      if (ctx.signal?.aborted) {
        throw new Error('Job aborted');
      }

      const record = payload.records[i]!;
      if (payload.deduplicate) {
        if (seen.has(record.id)) {
          duplicatesRemoved += 1;
          continue;
        }
        seen.add(record.id);
      }

      if (payload.minValue !== undefined && record.value < payload.minValue) {
        continue;
      }

      const current = groupTotals.get(record.group) ?? { count: 0, sum: 0 };
      current.count += 1;
      current.sum += record.value;
      groupTotals.set(record.group, current);
      processedCount += 1;
    }

    await ctx.reportProgress?.(100);

    const aggregates: Record<string, { count: number; sum: number; avg: number }> = {};
    for (const [group, stats] of groupTotals.entries()) {
      aggregates[group] = {
        count: stats.count,
        sum: stats.sum,
        avg: stats.sum / stats.count,
      };
    }

    return {
      inputCount: payload.records.length,
      duplicatesRemoved,
      processedCount,
      aggregates,
    };
  },
};
