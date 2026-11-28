import { and, asc, desc, eq, type SQL } from 'drizzle-orm';
import type { Database } from '../client.js';
import {
  jobEvents,
  jobs,
  type JobEventLevel,
  type JobEventRow,
  type JobEventType,
  type JobRow,
  type JobStatus,
} from '../schema.js';

export interface CreateJobInput {
  type: string;
  payload: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  timeoutMs?: number;
  idempotencyKey?: string;
  scheduledAt?: Date;
  apiKeyId?: string;
}

export interface ListJobsFilter {
  status?: JobStatus;
  type?: string;
  limit?: number;
  offset?: number;
}

export interface UpdateJobStatusInput {
  status: JobStatus;
  result?: Record<string, unknown> | null;
  error?: string | null;
  progress?: number;
  attempts?: number;
  workerId?: string | null;
  startedAt?: Date;
  completedAt?: Date;
  eventType?: JobEventType;
  level?: JobEventLevel;
  message?: string;
  meta?: Record<string, unknown> | null;
}

export interface AddJobEventInput {
  jobId: string;
  type: JobEventType;
  level?: JobEventLevel;
  message: string;
  meta?: Record<string, unknown> | null;
}

export class JobRepository {
  constructor(private readonly db: Database) {}

  async create(input: CreateJobInput): Promise<JobRow> {
    const initialStatus: JobStatus =
      input.scheduledAt && input.scheduledAt.getTime() > Date.now() ? 'scheduled' : 'pending';

    return this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(jobs)
        .values({
          type: input.type,
          status: initialStatus,
          priority: input.priority ?? 5,
          payload: input.payload,
          maxAttempts: input.maxAttempts ?? 3,
          timeoutMs: input.timeoutMs ?? 30_000,
          idempotencyKey: input.idempotencyKey ?? null,
          scheduledAt: input.scheduledAt ?? null,
          apiKeyId: input.apiKeyId ?? null,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create job');
      }

      await tx.insert(jobEvents).values({
        jobId: created.id,
        type: 'state_change',
        level: 'info',
        message: `Job created with status ${initialStatus}`,
        meta: { status: initialStatus },
      });

      return created;
    });
  }

  async findById(id: string): Promise<JobRow | null> {
    const [row] = await this.db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
    return row ?? null;
  }

  async findByIdempotencyKey(key: string): Promise<JobRow | null> {
    const [row] = await this.db.select().from(jobs).where(eq(jobs.idempotencyKey, key)).limit(1);
    return row ?? null;
  }

  async list(filter: ListJobsFilter = {}): Promise<JobRow[]> {
    const conditions: SQL[] = [];
    if (filter.status !== undefined) conditions.push(eq(jobs.status, filter.status));
    if (filter.type !== undefined) conditions.push(eq(jobs.type, filter.type));

    const query = this.db.select().from(jobs);
    const filtered = conditions.length > 0 ? query.where(and(...conditions)) : query;

    return filtered
      .orderBy(desc(jobs.createdAt))
      .limit(filter.limit ?? 50)
      .offset(filter.offset ?? 0);
  }

  async updateStatus(id: string, patch: UpdateJobStatusInput): Promise<JobRow | null> {
    return this.db.transaction(async (tx) => {
      const updateSet: Partial<typeof jobs.$inferInsert> = {
        status: patch.status,
        updatedAt: new Date(),
      };

      if (patch.result !== undefined) updateSet.result = patch.result;
      if (patch.error !== undefined) updateSet.error = patch.error;
      if (patch.progress !== undefined) updateSet.progress = patch.progress;
      if (patch.attempts !== undefined) updateSet.attempts = patch.attempts;
      if (patch.workerId !== undefined) updateSet.workerId = patch.workerId;
      if (patch.startedAt !== undefined) updateSet.startedAt = patch.startedAt;
      if (patch.completedAt !== undefined) updateSet.completedAt = patch.completedAt;

      const [updated] = await tx.update(jobs).set(updateSet).where(eq(jobs.id, id)).returning();
      if (!updated) {
        return null;
      }

      await tx.insert(jobEvents).values({
        jobId: id,
        type: patch.eventType ?? 'state_change',
        level: patch.level ?? 'info',
        message: patch.message ?? `Status changed to ${patch.status}`,
        meta: patch.meta ?? { status: patch.status },
      });

      return updated;
    });
  }

  async claimPendingBatch(limit: number): Promise<JobRow[]> {
    return this.db.transaction(async (tx) =>
      tx
        .select()
        .from(jobs)
        .where(eq(jobs.status, 'pending'))
        .orderBy(asc(jobs.priority), asc(jobs.createdAt))
        .limit(limit)
        .for('update', { skipLocked: true }),
    );
  }

  async addEvent(input: AddJobEventInput): Promise<JobEventRow> {
    const [event] = await this.db
      .insert(jobEvents)
      .values({
        jobId: input.jobId,
        type: input.type,
        level: input.level ?? 'info',
        message: input.message,
        meta: input.meta ?? null,
      })
      .returning();

    if (!event) {
      throw new Error(`Failed to add event for job ${input.jobId}`);
    }

    return event;
  }

  async listEvents(jobId: string, limit = 100): Promise<JobEventRow[]> {
    return this.db
      .select()
      .from(jobEvents)
      .where(eq(jobEvents.jobId, jobId))
      .orderBy(asc(jobEvents.createdAt))
      .limit(limit);
  }
}
