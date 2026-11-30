import { Queue, type ConnectionOptions, type Job } from 'bullmq';

export const DEFAULT_QUEUE_NAME = 'jobs';

export interface JobQueuePayload {
  jobId: string;
  type: string;
  payload: Record<string, unknown>;
}

export type JobQueueResult = Record<string, unknown>;

export interface EnqueueJobInput {
  jobId: string;
  type: string;
  payload: Record<string, unknown>;
  priority?: number;
  delayMs?: number;
  maxAttempts?: number;
}

export class JobQueue {
  private readonly queue: Queue<JobQueuePayload, JobQueueResult, string>;

  constructor(connection: ConnectionOptions, queueName = DEFAULT_QUEUE_NAME) {
    this.queue = new Queue<JobQueuePayload, JobQueueResult, string>(queueName, { connection });
  }

  async enqueue(input: EnqueueJobInput): Promise<Job<JobQueuePayload, JobQueueResult, string>> {
    return this.queue.add(
      input.type,
      {
        jobId: input.jobId,
        type: input.type,
        payload: input.payload,
      },
      {
        jobId: input.jobId,
        priority: input.priority,
        delay: input.delayMs,
        attempts: input.maxAttempts ?? 1,
      },
    );
  }

  async getJob(jobId: string): Promise<Job<JobQueuePayload, JobQueueResult, string> | undefined> {
    return this.queue.getJob(jobId);
  }

  async getCounts(): Promise<Record<string, number>> {
    return this.queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
  }

  async clear(): Promise<void> {
    await this.queue.obliterate({ force: true });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
