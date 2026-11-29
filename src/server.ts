import 'dotenv/config';
import { createApp } from './api/app.js';
import { loadEnv } from './config/env.js';
import { createDb, type DbClient } from './db/client.js';
import { JobRepository } from './db/repositories/job.repository.js';
import { JobTypeRepository } from './db/repositories/job-type.repository.js';

const env = loadEnv();
const dbClient: DbClient | null = env.DATABASE_URL ? createDb(env.DATABASE_URL) : null;

const app = createApp(
  dbClient
    ? {
        jobsRepo: new JobRepository(dbClient.db),
        jobTypesRepo: new JobTypeRepository(dbClient.db),
      }
    : {},
);

const server = app.listen(env.PORT, () => {
  console.log(`API listening on port ${env.PORT} (${env.NODE_ENV})`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    void (dbClient ? dbClient.close() : Promise.resolve()).finally(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
