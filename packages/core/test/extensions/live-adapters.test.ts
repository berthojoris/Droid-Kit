import { describe, expect, it } from 'vitest';

import {
  probePlaywrightAvailability,
  runCommandBenchmarkSample,
  sendNotification,
} from '../../src/index.js';

describe('live adapter helpers (notifications, perf probe, visual runner)', () => {
  it('delivers webhook notification with mock fetch and rejects missing env value', async () => {
    const event = {
      eventId: 'evt-1',
      runId: 'run-1',
      kind: 'run-completed' as const,
      summary: 'all ok api_key=MYSECRETVALUE123',
      at: '2026-12-25T08:00:00.000Z',
    };
    const missing = await sendNotification(
      {
        enabled: true,
        channel: 'webhook',
        secretEnvRef: 'DK_TEST_HOOK',
        maxRetries: 1,
        timeoutMs: 2000,
        rateLimitPerMinute: 10,
      },
      event,
      { seenEventIds: new Set(), recentDeliveryTimestampsMs: [] },
      { env: {} },
    );
    expect(missing.status).toBe('missing-env-value');

    let capturedBody = '';
    const ok = await sendNotification(
      {
        enabled: true,
        channel: 'discord',
        secretEnvRef: 'DK_TEST_HOOK',
        maxRetries: 1,
        timeoutMs: 2000,
        rateLimitPerMinute: 10,
      },
      event,
      { seenEventIds: new Set(), recentDeliveryTimestampsMs: [] },
      {
        env: { DK_TEST_HOOK: 'https://example.invalid/webhook' },
        fetchFn: (_url, init) => {
          capturedBody = typeof init?.body === 'string' ? init.body : '';
          return Promise.resolve(new Response('ok', { status: 200 }));
        },
      },
    );
    expect(ok.delivered).toBe(true);
    expect(capturedBody).not.toContain('MYSECRETVALUE123');
    expect(capturedBody).toContain('[REDACTED]');
  });

  it('measures a real argv benchmark subprocess cleanly', async () => {
    const sample = await runCommandBenchmarkSample({
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
    });
    expect(sample.ok).toBe(true);
    expect(sample.exitCode).toBe(0);
    expect(sample.valueMs).toBeGreaterThan(0);
  });

  it('reports blocked cleanly when optional Playwright is absent', async () => {
    const probe = await probePlaywrightAvailability(() =>
      Promise.reject(new Error('not installed')),
    );
    expect(probe.available).toBe(false);
    expect(probe.status).toBe('blocked');
  });
});
