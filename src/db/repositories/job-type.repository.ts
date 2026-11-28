import { asc, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { jobTypes, type JobTypeRow } from '../schema.js';

export interface UpsertJobTypeInput {
  name: string;
  description?: string;
  defaultTimeoutMs?: number;
  defaultMaxAttempts?: number;
  enabled?: boolean;
}

export class JobTypeRepository {
  constructor(private readonly db: Database) {}

  async upsert(input: UpsertJobTypeInput): Promise<JobTypeRow> {
    const updateSet: Partial<typeof jobTypes.$inferInsert> = {};
    if (input.description !== undefined) updateSet.description = input.description;
    if (input.defaultTimeoutMs !== undefined) updateSet.defaultTimeoutMs = input.defaultTimeoutMs;
    if (input.defaultMaxAttempts !== undefined) {
      updateSet.defaultMaxAttempts = input.defaultMaxAttempts;
    }
    if (input.enabled !== undefined) updateSet.enabled = input.enabled;

    const [row] = await this.db
      .insert(jobTypes)
      .values({
        name: input.name,
        description: input.description ?? '',
        defaultTimeoutMs: input.defaultTimeoutMs ?? 30_000,
        defaultMaxAttempts: input.defaultMaxAttempts ?? 3,
        enabled: input.enabled ?? true,
      })
      .onConflictDoUpdate({
        target: jobTypes.name,
        set: Object.keys(updateSet).length > 0 ? updateSet : { name: input.name },
      })
      .returning();

    if (!row) {
      throw new Error(`Failed to upsert job type: ${input.name}`);
    }

    return row;
  }

  async findByName(name: string): Promise<JobTypeRow | null> {
    const [row] = await this.db.select().from(jobTypes).where(eq(jobTypes.name, name)).limit(1);
    return row ?? null;
  }

  async list(): Promise<JobTypeRow[]> {
    return this.db.select().from(jobTypes).orderBy(asc(jobTypes.name));
  }
}
