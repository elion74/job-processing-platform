import { z } from 'zod';
import type { JobTypeDefinition } from '../job-registry.js';

const codeAnalysisPayloadSchema = z.object({
  repository: z.string().trim().min(1),
  files: z
    .array(
      z.object({
        path: z.string().trim().min(1),
        content: z.string(),
      }),
    )
    .min(1),
  rules: z
    .array(z.enum(['todo-check', 'line-length', 'secret-scan']))
    .default(['todo-check', 'secret-scan']),
});

export type CodeAnalysisPayload = z.infer<typeof codeAnalysisPayloadSchema>;

export interface CodeFinding {
  file: string;
  line: number;
  rule: 'todo-check' | 'line-length' | 'secret-scan';
  message: string;
}

const SECRET_PATTERN = /(api[_-]?key|secret|password)\s*=\s*['"][^'"]+['"]/i;
const TODO_PATTERN = /\b(TODO|FIXME)\b/;

export const codeAnalysisHandler: JobTypeDefinition<CodeAnalysisPayload> = {
  type: 'code-analysis',
  description: 'Static analysis for repository files (TODOs, line length, hardcoded secrets)',
  schema: codeAnalysisPayloadSchema,
  defaultTimeoutMs: 30_000,
  defaultMaxAttempts: 3,
  async execute(payload, ctx) {
    const findings: CodeFinding[] = [];
    let totalLines = 0;

    for (let i = 0; i < payload.files.length; i += 1) {
      if (ctx.signal?.aborted) {
        throw new Error('Job aborted');
      }

      const file = payload.files[i]!;
      const lines = file.content.split('\n');
      totalLines += lines.length;

      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const line = lines[lineIdx] ?? '';
        const lineNumber = lineIdx + 1;

        if (payload.rules.includes('todo-check') && TODO_PATTERN.test(line)) {
          findings.push({
            file: file.path,
            line: lineNumber,
            rule: 'todo-check',
            message: 'Open TODO/FIXME comment found',
          });
        }

        if (payload.rules.includes('line-length') && line.length > 120) {
          findings.push({
            file: file.path,
            line: lineNumber,
            rule: 'line-length',
            message: `Line exceeds 120 characters (${line.length})`,
          });
        }

        if (payload.rules.includes('secret-scan') && SECRET_PATTERN.test(line)) {
          findings.push({
            file: file.path,
            line: lineNumber,
            rule: 'secret-scan',
            message: 'Potential hardcoded secret detected',
          });
        }
      }

      const progress = Math.round(((i + 1) / payload.files.length) * 100);
      await ctx.reportProgress?.(progress);
    }

    return {
      repository: payload.repository,
      summary: {
        filesScanned: payload.files.length,
        totalLines,
        warnings: findings.length,
      },
      findings,
    };
  },
};
