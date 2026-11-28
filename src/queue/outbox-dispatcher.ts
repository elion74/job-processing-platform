import type { JobRepository } from '../db/repositories/job.repository.js';
import type { JobQueue } from './job-queue.js';

export interface OutboxDispatcherOptions {
  batchSize?: number;
  pollIntervalMs?: number;
}

export class OutboxDispatcher {
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly jobsRepo: JobRepository,
    private readonly jobQueue: JobQueue,
    options: OutboxDispatcherOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 50;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
  }

  async dispatchOnce(): Promise<number> {
    const pendingJobs = await this.jobsRepo.claimPendingBatch(this.batchSize);
    let dispatched = 0;

    for (const job of pendingJobs) {
      await this.jobQueue.enqueue({
        jobId: job.id,
        type: job.type,
        payload: job.payload,
        priority: job.priority,
        maxAttempts: job.maxAttempts,
      });

      await this.jobsRepo.updateStatus(job.id, { status: 'queued' });
      dispatched += 1;
    }

    return dispatched;
  }

  start(): void {
    if (this.timer) return;

    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void this.dispatchOnce().finally(() => {
        this.running = false;
      });
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
