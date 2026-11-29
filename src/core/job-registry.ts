import type { z } from 'zod';

export type JobLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface JobHandlerContext {
  jobId: string;
  type: string;
  attempt: number;
  signal?: AbortSignal;
  reportProgress?: (progress: number) => void | Promise<void>;
  log?: (message: string, level?: JobLogLevel) => void | Promise<void>;
}

export interface JobTypeDefinition<
  TPayload = unknown,
  TResult extends Record<string, unknown> = Record<string, unknown>,
> {
  type: string;
  description: string;
  schema: z.ZodType<TPayload, z.ZodTypeDef, unknown>;
  defaultTimeoutMs?: number;
  defaultMaxAttempts?: number;
  execute: (payload: TPayload, ctx: JobHandlerContext) => Promise<TResult>;
}

export interface JobTypeMetadata {
  type: string;
  description: string;
  defaultTimeoutMs: number;
  defaultMaxAttempts: number;
}

export interface PayloadValidationIssue {
  path: string;
  message: string;
}

export class UnknownJobTypeError extends Error {
  readonly code = 'UNKNOWN_JOB_TYPE';

  constructor(public readonly jobType: string) {
    super(`Unknown job type: ${jobType}`);
    this.name = 'UnknownJobTypeError';
  }
}

export class DuplicateJobTypeError extends Error {
  readonly code = 'DUPLICATE_JOB_TYPE';

  constructor(public readonly jobType: string) {
    super(`Job type already registered: ${jobType}`);
    this.name = 'DuplicateJobTypeError';
  }
}

export class InvalidJobPayloadError extends Error {
  readonly code = 'INVALID_JOB_PAYLOAD';

  constructor(
    public readonly jobType: string,
    public readonly issues: PayloadValidationIssue[],
  ) {
    const summary = issues.map((i) => `${i.path || 'payload'}: ${i.message}`).join('; ');
    super(`Invalid payload for job type "${jobType}": ${summary}`);
    this.name = 'InvalidJobPayloadError';
  }
}

interface RegisteredHandler {
  metadata: JobTypeMetadata;
  schema: z.ZodType<unknown, z.ZodTypeDef, unknown>;
  execute: (payload: unknown, ctx: JobHandlerContext) => Promise<Record<string, unknown>>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;

export class JobTypeRegistry {
  private readonly handlers = new Map<string, RegisteredHandler>();

  register<TPayload, TResult extends Record<string, unknown>>(
    def: JobTypeDefinition<TPayload, TResult>,
  ): this {
    const type = def.type.trim();
    if (!type) {
      throw new Error('Job type name must not be empty');
    }
    if (this.handlers.has(type)) {
      throw new DuplicateJobTypeError(type);
    }

    this.handlers.set(type, {
      metadata: {
        type,
        description: def.description,
        defaultTimeoutMs: def.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        defaultMaxAttempts: def.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      },
      schema: def.schema,
      execute: (payload, ctx) => def.execute(payload as TPayload, ctx),
    });

    return this;
  }

  has(type: string): boolean {
    return this.handlers.has(type);
  }

  getMetadata(type: string): JobTypeMetadata | undefined {
    return this.handlers.get(type)?.metadata;
  }

  list(): JobTypeMetadata[] {
    return Array.from(this.handlers.values())
      .map((entry) => entry.metadata)
      .sort((a, b) => a.type.localeCompare(b.type));
  }

  validatePayload(type: string, rawPayload: unknown): unknown {
    const entry = this.handlers.get(type);
    if (!entry) {
      throw new UnknownJobTypeError(type);
    }

    const parsed = entry.schema.safeParse(rawPayload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new InvalidJobPayloadError(type, issues);
    }

    return parsed.data;
  }

  async execute(
    type: string,
    rawPayload: unknown,
    ctx: JobHandlerContext,
  ): Promise<Record<string, unknown>> {
    const entry = this.handlers.get(type);
    if (!entry) {
      throw new UnknownJobTypeError(type);
    }

    const parsedPayload = this.validatePayload(type, rawPayload);
    return entry.execute(parsedPayload, ctx);
  }
}
