import { describe, expect, it } from 'vitest';
import { parseRedisConnection } from '../src/queue/connection.js';

describe('parseRedisConnection', () => {
  it('parses standard redis url with defaults', () => {
    expect(parseRedisConnection('redis://localhost:6379')).toEqual({
      host: 'localhost',
      port: 6379,
      maxRetriesPerRequest: null,
    });
  });

  it('parses auth, db index and rediss TLS', () => {
    expect(parseRedisConnection('rediss://admin:secret@redis.internal:6380/2')).toEqual({
      host: 'redis.internal',
      port: 6380,
      username: 'admin',
      password: 'secret',
      db: 2,
      tls: {},
      maxRetriesPerRequest: null,
    });
  });

  it('rejects unsupported protocol or invalid db index', () => {
    expect(() => parseRedisConnection('http://localhost:6379')).toThrow(/protocol/i);
    expect(() => parseRedisConnection('redis://localhost:6379/abc')).toThrow(/database/i);
  });
});
