import { Router } from 'express';
import type { JobRepository } from '../../db/repositories/job.repository.js';
import type { JobTypeRepository } from '../../db/repositories/job-type.repository.js';
import { HttpError } from '../errors.js';
import {
  createJobBodySchema,
  jobIdParamSchema,
  listJobsQuerySchema,
} from '../schemas/job.schema.js';

export interface JobsRouterDeps {
  jobsRepo: JobRepository;
  jobTypesRepo: JobTypeRepository;
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code?: string }).code === '23505') return true;
  if ('cause' in err) return isUniqueViolation((err as { cause?: unknown }).cause);
  return false;
}

export function createJobsRouter({ jobsRepo, jobTypesRepo }: JobsRouterDeps): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const body = createJobBodySchema.parse(req.body);
    const headerKey = req.header('idempotency-key')?.trim();
    const idempotencyKey = headerKey || body.idempotencyKey;

    if (idempotencyKey) {
      const existing = await jobsRepo.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        res.status(200).json({ job: existing, idempotent: true });
        return;
      }
    }

    const jobType = await jobTypesRepo.findByName(body.type);
    if (!jobType || !jobType.enabled) {
      throw new HttpError(400, 'UNKNOWN_JOB_TYPE', `Unknown or disabled job type: ${body.type}`);
    }

    try {
      const job = await jobsRepo.create({
        type: body.type,
        payload: body.payload,
        priority: body.priority,
        maxAttempts: body.maxAttempts ?? jobType.defaultMaxAttempts,
        timeoutMs: body.timeoutMs ?? jobType.defaultTimeoutMs,
        scheduledAt: body.scheduledAt,
        idempotencyKey,
      });

      res.status(202).location(`/api/jobs/${job.id}`).json({ job });
    } catch (err) {
      if (idempotencyKey && isUniqueViolation(err)) {
        const existing = await jobsRepo.findByIdempotencyKey(idempotencyKey);
        if (existing) {
          res.status(200).json({ job: existing, idempotent: true });
          return;
        }
      }
      throw err;
    }
  });

  router.get('/', async (req, res) => {
    const query = listJobsQuerySchema.parse(req.query);
    const jobs = await jobsRepo.list(query);

    res.status(200).json({
      jobs,
      pagination: {
        limit: query.limit,
        offset: query.offset,
        count: jobs.length,
      },
    });
  });

  router.get('/:id', async (req, res) => {
    const { id } = jobIdParamSchema.parse(req.params);
    const job = await jobsRepo.findById(id);

    if (!job) {
      throw new HttpError(404, 'JOB_NOT_FOUND', `Job not found: ${id}`);
    }

    const events = await jobsRepo.listEvents(id);
    res.status(200).json({ job, events });
  });

  return router;
}
