import express, { type Request, type Response } from 'express';
import type { JobRepository } from '../db/repositories/job.repository.js';
import type { JobTypeRepository } from '../db/repositories/job-type.repository.js';
import { errorHandler } from './errors.js';
import { createJobsRouter } from './routes/jobs.routes.js';

export interface AppDependencies {
  jobsRepo?: JobRepository;
  jobTypesRepo?: JobTypeRepository;
}

export function createApp(deps: AppDependencies = {}) {
  const app = express();

  app.use(express.json());

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  if (deps.jobsRepo && deps.jobTypesRepo) {
    app.use('/api/jobs', createJobsRouter({ jobsRepo: deps.jobsRepo, jobTypesRepo: deps.jobTypesRepo }));
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not Found' });
  });

  app.use(errorHandler);

  return app;
}
