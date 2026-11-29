import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/app.js';
import { createDb, type DbClient } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { JobRepository } from '../../src/db/repositories/job.repository.js';
import { JobTypeRepository } from '../../src/db/repositories/job-type.repository.js';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5433/job_processing';

describe('Jobs REST API', () => {
  let dbClient: DbClient;
  let jobsRepo: JobRepository;
  let jobTypesRepo: JobTypeRepository;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    dbClient = createDb(databaseUrl);
    jobsRepo = new JobRepository(dbClient.db);
    jobTypesRepo = new JobTypeRepository(dbClient.db);
    app = createApp({ jobsRepo, jobTypesRepo });
  });

  beforeEach(async () => {
    await dbClient.db.execute(
      sql`TRUNCATE TABLE job_events, jobs, job_types, workers, api_keys CASCADE`,
    );
  });

  afterAll(async () => {
    await dbClient.close();
  });

  it('POST /api/jobs creates a job with job-type defaults and returns 202', async () => {
    await jobTypesRepo.upsert({
      name: 'code-analysis',
      defaultTimeoutMs: 45_000,
      defaultMaxAttempts: 4,
    });

    const res = await request(app)
      .post('/api/jobs')
      .send({
        type: 'code-analysis',
        priority: 'high',
        payload: { repository: 'acme/api' },
      });

    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/jobs/${res.body.job.id}`);
    expect(res.body.job).toMatchObject({
      type: 'code-analysis',
      status: 'pending',
      priority: 1,
      timeoutMs: 45_000,
      maxAttempts: 4,
      payload: { repository: 'acme/api' },
    });
  });

  it('POST /api/jobs sets status to scheduled when scheduledAt is in the future', async () => {
    await jobTypesRepo.upsert({ name: 'data-processing' });
    const futureDate = new Date(Date.now() + 60_000).toISOString();

    const res = await request(app).post('/api/jobs').send({
      type: 'data-processing',
      scheduledAt: futureDate,
      payload: { batch: 'q4' },
    });

    expect(res.status).toBe(202);
    expect(res.body.job.status).toBe('scheduled');
  });

  it('POST /api/jobs rejects unknown or disabled job types with 400', async () => {
    await jobTypesRepo.upsert({ name: 'disabled-job', enabled: false });

    const unknownRes = await request(app).post('/api/jobs').send({ type: 'missing-type' });
    expect(unknownRes.status).toBe(400);
    expect(unknownRes.body.code).toBe('UNKNOWN_JOB_TYPE');

    const disabledRes = await request(app).post('/api/jobs').send({ type: 'disabled-job' });
    expect(disabledRes.status).toBe(400);
    expect(disabledRes.body.code).toBe('UNKNOWN_JOB_TYPE');
  });

  it('POST /api/jobs validates body and malformed JSON with 400', async () => {
    const invalidBody = await request(app).post('/api/jobs').send({ type: '', priority: 999 });
    expect(invalidBody.status).toBe(400);
    expect(invalidBody.body.code).toBe('VALIDATION_ERROR');

    const badJson = await request(app)
      .post('/api/jobs')
      .set('Content-Type', 'application/json')
      .send('{"type":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.code).toBe('INVALID_JSON');
  });

  it('POST /api/jobs supports idempotency via header and body without duplicating jobs', async () => {
    await jobTypesRepo.upsert({ name: 'data-processing' });

    const first = await request(app)
      .post('/api/jobs')
      .set('Idempotency-Key', 'idem-header-1')
      .send({ type: 'data-processing', payload: { run: 1 } });

    expect(first.status).toBe(202);

    const replay = await request(app)
      .post('/api/jobs')
      .set('Idempotency-Key', 'idem-header-1')
      .send({ type: 'data-processing', payload: { run: 1 } });

    expect(replay.status).toBe(200);
    expect(replay.body.idempotent).toBe(true);
    expect(replay.body.job.id).toBe(first.body.job.id);

    const bodyFirst = await request(app)
      .post('/api/jobs')
      .send({ type: 'data-processing', idempotencyKey: 'idem-body-1', payload: {} });
    const bodyReplay = await request(app)
      .post('/api/jobs')
      .send({ type: 'data-processing', idempotencyKey: 'idem-body-1', payload: {} });

    expect(bodyFirst.status).toBe(202);
    expect(bodyReplay.status).toBe(200);
    expect(bodyReplay.body.job.id).toBe(bodyFirst.body.job.id);

    const stored = await jobsRepo.list();
    expect(stored).toHaveLength(2);
  });

  it('GET /api/jobs/:id returns job with events, 404 when missing, and 400 for invalid UUID', async () => {
    await jobTypesRepo.upsert({ name: 'code-analysis' });
    const created = await jobsRepo.create({ type: 'code-analysis', payload: { files: 3 } });

    const ok = await request(app).get(`/api/jobs/${created.id}`);
    expect(ok.status).toBe(200);
    expect(ok.body.job.id).toBe(created.id);
    expect(ok.body.events).toHaveLength(1);
    expect(ok.body.events[0].type).toBe('state_change');

    const missing = await request(app).get('/api/jobs/550e8400-e29b-41d4-a716-446655440000');
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('JOB_NOT_FOUND');

    const invalidId = await request(app).get('/api/jobs/not-a-uuid');
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.code).toBe('VALIDATION_ERROR');
  });

  it('GET /api/jobs filters by status and type, paginates, and validates query', async () => {
    await jobTypesRepo.upsert({ name: 'code-analysis' });
    await jobTypesRepo.upsert({ name: 'data-processing' });

    const j1 = await jobsRepo.create({ type: 'code-analysis', payload: {} });
    await jobsRepo.create({ type: 'code-analysis', payload: {} });
    await jobsRepo.create({ type: 'data-processing', payload: {} });
    await jobsRepo.updateStatus(j1.id, { status: 'queued' });

    const byStatus = await request(app).get('/api/jobs?status=queued');
    expect(byStatus.status).toBe(200);
    expect(byStatus.body.jobs).toHaveLength(1);
    expect(byStatus.body.jobs[0].id).toBe(j1.id);

    const byType = await request(app).get('/api/jobs?type=code-analysis&limit=1&offset=0');
    expect(byType.status).toBe(200);
    expect(byType.body.jobs).toHaveLength(1);
    expect(byType.body.pagination).toEqual({ limit: 1, offset: 0, count: 1 });

    const invalidQuery = await request(app).get('/api/jobs?status=bogus');
    expect(invalidQuery.status).toBe(400);
    expect(invalidQuery.body.code).toBe('VALIDATION_ERROR');
  });
});
