import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbClient } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { JobRepository } from '../../src/db/repositories/job.repository.js';
import { JobTypeRepository } from '../../src/db/repositories/job-type.repository.js';
import { parseRedisConnection } from '../../src/queue/connection.js';
import { JobQueue } from '../../src/queue/job-queue.js';
import { JobWorker } from '../../src/queue/job-worker.js';
import { OutboxDispatcher } from '../../src/queue/outbox-dispatcher.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5433/job_processing';

describe('Redis/BullMQ queue and worker integration', () => {
  const connection = parseRedisConnection(redisUrl);
  let dbClient: DbClient;
  let jobTypesRepo: JobTypeRepository;
  let jobsRepo: JobRepository;

  const queuesToClose: JobQueue[] = [];
  const workersToClose: JobWorker[] = [];

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    dbClient = createDb(databaseUrl);
    jobTypesRepo = new JobTypeRepository(dbClient.db);
    jobsRepo = new JobRepository(dbClient.db);
  });

  afterEach(async () => {
    for (const worker of workersToClose.splice(0)) {
      await worker.close();
    }
    for (const queue of queuesToClose.splice(0)) {
      await queue.clear();
      await queue.close();
    }
    await dbClient.db.execute(
      sql`TRUNCATE TABLE job_events, jobs, job_types, workers, api_keys CASCADE`,
    );
  });

  afterAll(async () => {
    await dbClient.close();
  });

  it('enqueues a job, consumes it in a worker and reports success', async () => {
    const queueName = `jobs-test-${randomUUID()}`;
    const queue = new JobQueue(connection, queueName);
    queuesToClose.push(queue);

    const done = new Promise<{ jobId: string; result: Record<string, unknown> }>((resolve, reject) => {
      const worker = new JobWorker(
        connection,
        async (payload) => ({ doubled: Number(payload.value) * 2 }),
        { queueName },
      );
      workersToClose.push(worker);

      worker.onCompleted((jobId, result) => resolve({ jobId, result }));
      worker.onFailed((_jobId, error) => reject(error));

      void worker.waitUntilReady().then(() =>
        queue.enqueue({
          jobId: 'job-success-1',
          type: 'data-processing',
          payload: { value: 21 },
        }),
      );
    });

    const outcome = await done;
    expect(outcome.jobId).toBe('job-success-1');
    expect(outcome.result).toEqual({ doubled: 42 });
  });

  it('deduplicates enqueued jobs by jobId', async () => {
    const queueName = `jobs-test-${randomUUID()}`;
    const queue = new JobQueue(connection, queueName);
    queuesToClose.push(queue);

    await queue.enqueue({ jobId: 'dup-1', type: 'code-analysis', payload: { n: 1 } });
    await queue.enqueue({ jobId: 'dup-1', type: 'code-analysis', payload: { n: 2 } });

    const counts = await queue.getCounts();
    expect(counts.waiting).toBe(1);
  });

  it('reports handler errors as failed jobs', async () => {
    const queueName = `jobs-test-${randomUUID()}`;
    const queue = new JobQueue(connection, queueName);
    queuesToClose.push(queue);

    const failed = new Promise<{ jobId: string; error: Error }>((resolve) => {
      const worker = new JobWorker(
        connection,
        async () => {
          throw new Error('handler exploded');
        },
        { queueName },
      );
      workersToClose.push(worker);

      worker.onFailed((jobId, error) => resolve({ jobId, error }));

      void worker.waitUntilReady().then(() =>
        queue.enqueue({
          jobId: 'job-fail-1',
          type: 'code-analysis',
          payload: {},
          maxAttempts: 1,
        }),
      );
    });

    const outcome = await failed;
    expect(outcome.jobId).toBe('job-fail-1');
    expect(outcome.error.message).toBe('handler exploded');
  });

  it('dispatches pending Postgres jobs through BullMQ to worker and persists outcomes', async () => {
    const queueName = `jobs-test-${randomUUID()}`;
    const queue = new JobQueue(connection, queueName);
    queuesToClose.push(queue);

    await jobTypesRepo.upsert({ name: 'data-processing' });

    const okJob = await jobsRepo.create({
      type: 'data-processing',
      payload: { input: 5 },
      maxAttempts: 1,
    });
    const badJob = await jobsRepo.create({
      type: 'data-processing',
      payload: { shouldFail: true },
      maxAttempts: 1,
    });

    const dispatcher = new OutboxDispatcher(jobsRepo, queue);
    const dispatched = await dispatcher.dispatchOnce();
    expect(dispatched).toBe(2);

    expect((await jobsRepo.findById(okJob.id))?.status).toBe('queued');
    expect((await jobsRepo.findById(badJob.id))?.status).toBe('queued');

    const settled = new Promise<void>((resolve) => {
      let count = 0;
      const checkDone = () => {
        count += 1;
        if (count === 2) resolve();
      };

      const worker = new JobWorker(
        connection,
        async (payload) => {
          if (payload.shouldFail) {
            throw new Error('bad payload');
          }
          return { squared: Number(payload.input) ** 2 };
        },
        { queueName, jobsRepo },
      );
      workersToClose.push(worker);

      worker.onCompleted(() => checkDone());
      worker.onFailed(() => checkDone());
    });

    await settled;

    const finalOk = await jobsRepo.findById(okJob.id);
    expect(finalOk?.status).toBe('completed');
    expect(finalOk?.progress).toBe(100);
    expect(finalOk?.result).toEqual({ squared: 25 });

    const finalBad = await jobsRepo.findById(badJob.id);
    expect(finalBad?.status).toBe('failed');
    expect(finalBad?.error).toBe('bad payload');

    const okEvents = await jobsRepo.listEvents(okJob.id);
    expect(okEvents.map((e) => e.type)).toEqual([
      'state_change',
      'state_change',
      'state_change',
      'state_change',
    ]);
  });
});
