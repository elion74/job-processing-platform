import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbClient } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { JobRepository } from '../../src/db/repositories/job.repository.js';
import { JobTypeRepository } from '../../src/db/repositories/job-type.repository.js';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/job_processing';

describe('PostgreSQL repositories', () => {
  let client: DbClient;
  let jobTypesRepo: JobTypeRepository;
  let jobsRepo: JobRepository;

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    client = createDb(databaseUrl);
    jobTypesRepo = new JobTypeRepository(client.db);
    jobsRepo = new JobRepository(client.db);
  });

  beforeEach(async () => {
    await client.db.execute(
      sql`TRUNCATE TABLE job_events, jobs, job_types, workers, api_keys CASCADE`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  it('creates, updates, finds and lists job types', async () => {
    const created = await jobTypesRepo.upsert({
      name: 'code-analysis',
      description: 'Static code checks',
      defaultTimeoutMs: 45_000,
      defaultMaxAttempts: 2,
    });

    expect(created.name).toBe('code-analysis');
    expect(created.defaultTimeoutMs).toBe(45_000);
    expect(created.enabled).toBe(true);

    const updated = await jobTypesRepo.upsert({
      name: 'code-analysis',
      description: 'Updated description',
      defaultTimeoutMs: 60_000,
    });
    expect(updated.description).toBe('Updated description');
    expect(updated.defaultTimeoutMs).toBe(60_000);

    await jobTypesRepo.upsert({ name: 'data-processing', description: 'Batch transform' });

    const found = await jobTypesRepo.findByName('code-analysis');
    expect(found?.description).toBe('Updated description');
    expect(await jobTypesRepo.findByName('unknown')).toBeNull();

    const all = await jobTypesRepo.list();
    expect(all.map((t) => t.name)).toEqual(['code-analysis', 'data-processing']);
  });

  it('creates a job with defaults and records initial state event', async () => {
    await jobTypesRepo.upsert({ name: 'code-analysis' });

    const job = await jobsRepo.create({
      type: 'code-analysis',
      payload: { repo: 'acme/api' },
    });

    expect(job.id).toBeTruthy();
    expect(job.status).toBe('pending');
    expect(job.priority).toBe(5);
    expect(job.progress).toBe(0);
    expect(job.attempts).toBe(0);

    const loaded = await jobsRepo.findById(job.id);
    expect(loaded?.payload).toEqual({ repo: 'acme/api' });

    const events = await jobsRepo.listEvents(job.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('state_change');
    expect(events[0]?.message).toContain('pending');
  });

  it('enforces partial unique constraint on idempotency_key', async () => {
    await jobTypesRepo.upsert({ name: 'data-processing' });

    const first = await jobsRepo.create({
      type: 'data-processing',
      payload: { batch: 1 },
      idempotencyKey: 'req-123',
    });

    const foundByKey = await jobsRepo.findByIdempotencyKey('req-123');
    expect(foundByKey?.id).toBe(first.id);

    await expect(
      jobsRepo.create({
        type: 'data-processing',
        payload: { batch: 1 },
        idempotencyKey: 'req-123',
      }),
    ).rejects.toThrow();

    const noKeyA = await jobsRepo.create({ type: 'data-processing', payload: { batch: 2 } });
    const noKeyB = await jobsRepo.create({ type: 'data-processing', payload: { batch: 3 } });
    expect(noKeyA.id).not.toBe(noKeyB.id);
  });

  it('filters and paginates jobs', async () => {
    await jobTypesRepo.upsert({ name: 'code-analysis' });
    await jobTypesRepo.upsert({ name: 'data-processing' });

    const j1 = await jobsRepo.create({ type: 'code-analysis', payload: {} });
    await jobsRepo.create({ type: 'code-analysis', payload: {} });
    await jobsRepo.create({ type: 'data-processing', payload: {} });

    await jobsRepo.updateStatus(j1.id, { status: 'queued' });

    const onlyQueued = await jobsRepo.list({ status: 'queued' });
    expect(onlyQueued).toHaveLength(1);
    expect(onlyQueued[0]?.id).toBe(j1.id);

    const onlyCode = await jobsRepo.list({ type: 'code-analysis', limit: 1, offset: 0 });
    expect(onlyCode).toHaveLength(1);
  });

  it('tracks status transitions, errors, results and event history', async () => {
    await jobTypesRepo.upsert({ name: 'code-analysis' });
    const job = await jobsRepo.create({ type: 'code-analysis', payload: {} });

    const startedAt = new Date();
    const active = await jobsRepo.updateStatus(job.id, {
      status: 'active',
      attempts: 1,
      progress: 50,
      startedAt,
      message: 'Worker started job',
    });
    expect(active?.status).toBe('active');
    expect(active?.attempts).toBe(1);
    expect(active?.progress).toBe(50);

    await jobsRepo.addEvent({
      jobId: job.id,
      type: 'error',
      level: 'error',
      message: 'Handler timed out',
      meta: { timeoutMs: 30_000 },
    });

    const completedAt = new Date();
    const failed = await jobsRepo.updateStatus(job.id, {
      status: 'failed',
      error: 'Timeout after 30000ms',
      completedAt,
      eventType: 'error',
      level: 'error',
      message: 'Job failed permanently',
    });
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toBe('Timeout after 30000ms');

    const events = await jobsRepo.listEvents(job.id);
    expect(events.map((e) => e.type)).toEqual(['state_change', 'state_change', 'error', 'error']);
    expect(events[2]?.meta).toEqual({ timeoutMs: 30_000 });
  });

  it('claims pending jobs ordered by priority and creation time', async () => {
    await jobTypesRepo.upsert({ name: 'data-processing' });

    const low = await jobsRepo.create({ type: 'data-processing', payload: { n: 1 }, priority: 10 });
    const high = await jobsRepo.create({ type: 'data-processing', payload: { n: 2 }, priority: 1 });
    const normal = await jobsRepo.create({ type: 'data-processing', payload: { n: 3 }, priority: 5 });
    const alreadyQueued = await jobsRepo.create({
      type: 'data-processing',
      payload: { n: 4 },
      priority: 1,
    });
    await jobsRepo.updateStatus(alreadyQueued.id, { status: 'queued' });

    const batch = await jobsRepo.claimPendingBatch(2);
    expect(batch.map((j) => j.id)).toEqual([high.id, normal.id]);

    const rest = await jobsRepo.claimPendingBatch(10);
    expect(rest.map((j) => j.id)).toEqual([high.id, normal.id, low.id]);
  });
});
