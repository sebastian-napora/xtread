/**
 * @license
 * Copyright 2025 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { vi, describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  checkApiHealth,
  clearHealthCache,
  HEALTH_CACHE_TTL_MS,
} from './apiHealth.js';
import type { ApiConfig } from './systemKeys.js';

// `fetch` is mocked per-test below.
global.fetch = vi.fn() as unknown as typeof fetch;
const fetchMock = vi.mocked(global.fetch);

function localConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    name: 'Local',
    apiKey: 'test-key',
    baseUrl: 'http://localhost:11434/v1',
    isLocal: true,
    ...overrides,
  };
}

function okResponse(): Response {
  return new Response('ok', { status: 200 });
}

function jsonResponse(): Response {
  return new Response('{"data":[]}', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('checkApiHealth', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    clearHealthCache();
  });

  afterEach(() => {
    clearHealthCache();
  });

  it('returns "ready" when /health responds 200', async () => {
    fetchMock.mockResolvedValue(okResponse());

    const result = await checkApiHealth(localConfig());

    expect(result.state).toBe('ready');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://localhost:11434/v1/health',
    );
  });

  it('falls back to /v1/models when /health returns 404', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(jsonResponse());

    const result = await checkApiHealth(localConfig());

    expect(result.state).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'http://localhost:11434/v1/v1/models',
    );
  });

  it('treats 401 from /v1/models as reachable', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

    const result = await checkApiHealth(localConfig());

    expect(result.state).toBe('ready');
  });

  it('returns "down" when both probes fail with network errors', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

    const result = await checkApiHealth(localConfig());

    expect(result.state).toBe('down');
    expect(result.error).toBe('unreachable');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns "down" when both probes return 5xx', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));

    const result = await checkApiHealth(localConfig());

    expect(result.state).toBe('down');
  });

  it('returns "unknown" for non-local (cloud) endpoints without making any request', async () => {
    const result = await checkApiHealth(
      localConfig({
        isLocal: false,
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
      }),
    );

    expect(result.state).toBe('unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns "down" with error="missing base_url" when baseUrl is empty', async () => {
    const result = await checkApiHealth(localConfig({ baseUrl: '' }));

    expect(result.state).toBe('down');
    expect(result.error).toBe('missing base_url');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('strips trailing slashes from baseUrl before probing', async () => {
    fetchMock.mockResolvedValue(okResponse());

    await checkApiHealth(
      localConfig({ baseUrl: 'http://localhost:11434/v1/////' }),
    );

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://localhost:11434/v1/health',
    );
  });

  it('caches results within TTL', async () => {
    fetchMock.mockResolvedValue(okResponse());

    await checkApiHealth(localConfig());
    await checkApiHealth(localConfig());

    // Second call hits cache, fetch fires only once.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('force=true bypasses the cache', async () => {
    fetchMock.mockResolvedValue(okResponse());

    await checkApiHealth(localConfig());
    await checkApiHealth(localConfig(), { force: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts the request after timeoutMs', async () => {
    // Mock fetch that respects the AbortSignal: rejects with an AbortError
    // when the signal fires (mirrors real fetch behavior in Node 20+).
    fetchMock.mockImplementation(
      (_input, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal) {
            if (signal.aborted) {
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              );
              return;
            }
            signal.addEventListener('abort', () => {
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              );
            });
          } else {
            // No signal — never resolve (fail-safe).
          }
        }),
    );

    const result = await checkApiHealth(localConfig(), { timeoutMs: 50 });

    expect(result.state).toBe('down');
    expect(result.error).toBe('unreachable');
  });

  it('clearHealthCache makes the next call re-probe', async () => {
    fetchMock.mockResolvedValue(okResponse());

    await checkApiHealth(localConfig());
    clearHealthCache();
    await checkApiHealth(localConfig());

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends Authorization header when probing /v1/models', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(jsonResponse());

    await checkApiHealth(localConfig({ apiKey: 'sk-special' }));

    const modelsCallOpts = fetchMock.mock.calls[1]?.[1] as
      | RequestInit
      | undefined;
    expect(modelsCallOpts?.headers).toMatchObject({
      Authorization: 'Bearer sk-special',
    });
  });

  it('separates cache entries by baseUrl', async () => {
    fetchMock.mockResolvedValue(okResponse());

    await checkApiHealth(localConfig({ name: 'A', baseUrl: 'http://a/v1' }));
    await checkApiHealth(localConfig({ name: 'B', baseUrl: 'http://b/v1' }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('HEALTH_CACHE_TTL_MS', () => {
  it('is a positive number', () => {
    expect(typeof HEALTH_CACHE_TTL_MS).toBe('number');
    expect(HEALTH_CACHE_TTL_MS).toBeGreaterThan(0);
  });
});
