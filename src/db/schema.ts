import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export type JobStatus =
  | 'pending'
  | 'scheduled'
  | 'queued'
  | 'active'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type JobEventType = 'state_change' | 'progress' | 'log' | 'retry' | 'error';

export type JobEventLevel = 'debug' | 'info' | 'warn' | 'error';

export type WorkerStatus = 'online' | 'busy' | 'offline';

export const jobTypes = pgTable('job_types', {
  name: text('name').primaryKey(),
  description: text('description').notNull().default(''),
  defaultTimeoutMs: integer('default_timeout_ms').notNull().default(30_000),
  defaultMaxAttempts: integer('default_max_attempts').notNull().default(3),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workers = pgTable('workers', {
  id: text('id').primaryKey(),
  hostname: text('hostname').notNull(),
  status: text('status').$type<WorkerStatus>().notNull().default('online'),
  concurrency: integer('concurrency').notNull().default(1),
  currentJobId: uuid('current_job_id'),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
});

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: text('type')
      .notNull()
      .references(() => jobTypes.name),
    status: text('status').$type<JobStatus>().notNull().default('pending'),
    priority: integer('priority').notNull().default(5),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown> | null>(),
    error: text('error'),
    progress: integer('progress').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    timeoutMs: integer('timeout_ms').notNull().default(30_000),
    idempotencyKey: text('idempotency_key'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    workerId: text('worker_id').references(() => workers.id, { onDelete: 'set null' }),
    apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('jobs_status_priority_created_idx').on(table.status, table.priority, table.createdAt),
    uniqueIndex('jobs_idempotency_key_uidx')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

export const jobEvents = pgTable(
  'job_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    type: text('type').$type<JobEventType>().notNull(),
    level: text('level').$type<JobEventLevel>().notNull().default('info'),
    message: text('message').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('job_events_job_id_created_idx').on(table.jobId, table.createdAt)],
);

export type JobTypeRow = typeof jobTypes.$inferSelect;
export type NewJobTypeRow = typeof jobTypes.$inferInsert;
export type JobRow = typeof jobs.$inferSelect;
export type NewJobRow = typeof jobs.$inferInsert;
export type JobEventRow = typeof jobEvents.$inferSelect;
export type NewJobEventRow = typeof jobEvents.$inferInsert;
