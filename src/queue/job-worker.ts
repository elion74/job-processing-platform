import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { JobRepository } from '../db/repositories/job.repository.js';
import { DEFAULT_QUEUE_NAME, type JobQueuePayload, type JobQueueResult } from './job-queue.js';

export interface JobExecutionContext {
  jobId: string;
  type: string;
  attempt: number;
}

export type JobHandler = (
  payload: Record<string, unknown>,
  ctx: JobExecutionContext,
) => Promise<JobQueueResult>;

export interface JobWorkerOptions {
  queueName?: string;
  concurrency?: number;
  jobsRepo?: JobRepository;
}

export class JobWorker {
  private readonly worker: Worker<JobQueuePayload, JobQueueResult, string>;

  constructor(
    connection: ConnectionOptions,
    private readonly handler: JobHandler,
    private readonly options: JobWorkerOptions = {},
  ) {
    const queueName = options.queueName ?? DEFAULT_QUEUE_NAME;
    this.worker = new Worker<JobQueuePayload, JobQueueResult, string>(
      queueName,
      (bullJob) => this.process(bullJob),
      {
        connection,
        concurrency: options.concurrency ?? 1,
      },
    );
  }

  private async process(
    bullJob: Job<JobQueuePayload, JobQueueResult, string>,
  ): Promise<JobQueueResult> {
    const { jobId, type, payload } = bullJob.data;
    const attempt = bullJob.attemptsMade + 1;
    const maxAttempts = bullJob.opts.attempts ?? 1;
    const repo = this.options.jobsRepo;

    if (repo) {
      await repo.updateStatus(jobId, {
        status: 'active',
        attempts: attempt,
        startedAt: new Date(),
      });
    }

    try {
      const result = await this.handler(payload, { jobId, type, attempt });

      if (repo) {
        await repo.updateStatus(jobId, {
          status: 'completed',
          result,
          progress: 100,
          completedAt: new Date(),
        });
      }

      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);

      if (repo) {
        if (attempt >= maxAttempts) {
          await repo.updateStatus(jobId, {
            status: 'failed',
            error: errorMessage,
            completedAt: new Date(),
            eventType: 'error',
            level: 'error',
            message: errorMessage,
          });
        } else {
          await repo.addEvent({
            jobId,
            type: 'error',
            level: 'warn',
            message: `Attempt ${attempt}/${maxAttempts} failed: ${errorMessage}`,
          });
        }
      }

      throw err;
    }
  }

  async waitUntilReady(): Promise<void> {
    await this.worker.waitUntilReady();
  }

  onCompleted(listener: (jobId: string, result: JobQueueResult) => void): void {
    this.worker.on('completed', (job, result) => {
      listener(job.data.jobId, result);
    });
  }

  onFailed(listener: (jobId: string, error: Error) => void): void {
    this.worker.on('failed', (job, err) => {
      if (!job) return;
      listener(job.data.jobId, err);
    });
  }

  async close(): Promise<void> {
    await this.worker.close();
  }
}
