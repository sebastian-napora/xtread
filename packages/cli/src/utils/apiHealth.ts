/**
 * @license
 * Copyright 2025 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ApiConfig } from './systemKeys.js';

/**
 * Coarse-grained reachability state for an API endpoint.
 *
 * - `checking`  — probe in flight or no result yet
 * - `ready`     — endpoint responded successfully ("ready to use")
 * - `down`      — endpoint unreachable / errored ("not working")
 * - `unknown`   — not checked (e.g. cloud endpoints that are assumed up)
 */
export type HealthState = 'checking' | 'ready' | 'down' | 'unknown';

export interface HealthResult {
  state: HealthState;
  /** Round-trip latency in ms (only meaningful when state === 'ready'). */
  latencyMs?: number;
  /** Short error reason (only set when state === 'down'). */
  error?: string;
  /** Epoch milliseconds at which this result was produced. */
  timestamp: number;
}

export interface CheckHealthOptions {
  /** Bypass the in-memory cache and force a fresh probe. */
  force?: boolean;
  /** Per-request timeout in ms. Defaults to {@link HEALTH_TIMEOUT_MS}. */
  timeoutMs?: number;
}

/** How long a cached health result is considered fresh. */
export const HEALTH_CACHE_TTL_MS = 10_000;
/** Default per-request timeout for a health probe. */
export const HEALTH_TIMEOUT_MS = 3_000;

interface CacheEntry {
  result: HealthResult;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/**
 * Probe an OpenAI-compatible endpoint for reachability.
 *
 * Non-local endpoints (configs without `is_local: true`) are not probed —
 * cloud APIs are assumed reachable, and probing them on every dialog open
 * would needlessly burn a network round-trip.
 *
 * For local endpoints, the probe tries two URL shapes in order and resolves
 * to `ready` as soon as one responds:
 *   1. `GET {baseUrl}/health`        — vLLM / LiteLLM native health route
 *   2. `GET {baseUrl}/v1/models`     — OpenAI-compatible models listing
 *
 * 401/403 from `/v1/models` still counts as reachable (the server is up,
 * it just rate-limits unauthenticated listing).
 *
 * Results are cached per `baseUrl` for {@link HEALTH_CACHE_TTL_MS} so that
 * multiple components asking about the same endpoint share a single probe.
 */
export async function checkApiHealth(
  config: ApiConfig,
  opts: CheckHealthOptions = {},
): Promise<HealthResult> {
  const now = Date.now();
  const cacheKey = config.baseUrl ?? 'default';

  if (!opts.force) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached.result;
  }

  // Cloud endpoints: not probed.
  if (!config.isLocal) {
    return { state: 'unknown', timestamp: now };
  }

  const baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    const result: HealthResult = {
      state: 'down',
      error: 'missing base_url',
      timestamp: now,
    };
    cache.set(cacheKey, {
      result,
      expiresAt: now + HEALTH_CACHE_TTL_MS,
    });
    return result;
  }

  const result = await probeEndpoint(baseUrl, config.apiKey, opts.timeoutMs);
  cache.set(cacheKey, {
    result,
    expiresAt: now + HEALTH_CACHE_TTL_MS,
  });
  return result;
}

async function probeEndpoint(
  baseUrl: string,
  apiKey: string,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<HealthResult> {
  const timestamp = Date.now();
  // Ordered candidates — `/health` is faster (no auth) on vLLM/LiteLLM.
  const candidates: Array<{
    url: string;
    headers?: Record<string, string>;
  }> = [
    { url: `${baseUrl}/health` },
    {
      url: `${baseUrl}/v1/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
  ];

  for (const candidate of candidates) {
    const start = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(candidate.url, {
        method: 'GET',
        signal: controller.signal,
        headers: candidate.headers,
      });
      clearTimeout(timer);

      // 200 OK from /health, or 200/401/403 from /v1/models — server is up.
      // 401/403 from the models endpoint means the server is running but
      // the key is wrong/unauthorized; the endpoint itself is reachable.
      if (res.ok || res.status === 401 || res.status === 403) {
        return {
          state: 'ready',
          latencyMs: Date.now() - start,
          timestamp,
        };
      }
      // 404 / 5xx — try the next candidate URL.
    } catch {
      // network error or abort — try the next candidate URL.
    }
  }

  return { state: 'down', error: 'unreachable', timestamp };
}

/**
 * Clear cached health results. Call when API configs change (e.g. the keys
 * file is edited) so the next check is fresh.
 */
export function clearHealthCache(): void {
  cache.clear();
}
