/**
 * @license
 * Copyright 2025 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import type { ApiConfig } from '../../utils/systemKeys.js';
import {
  checkApiHealth,
  clearHealthCache,
  type HealthResult,
} from '../../utils/apiHealth.js';

export interface ApiHealthMap {
  [configName: string]: HealthResult;
}

export interface UseApiHealthResult {
  health: ApiHealthMap;
  /** Force a fresh probe of every config (bypass cache). */
  refresh: () => void;
}

/** Interval between automatic re-checks while the dialog stays open. */
const POLL_INTERVAL_MS = 15_000;

/**
 * Periodically health-checks the given API configs and exposes a map of
 * results keyed by {@link ApiConfig.name}.
 *
 * Cloud endpoints (`is_local !== true`) are skipped by {@link checkApiHealth}
 * — they will simply not appear in the returned map.
 *
 * Re-runs whenever the set of config names changes (e.g. user edits the
 * keys file and re-opens the dialog).
 */
export function useApiHealth(configs: ApiConfig[]): UseApiHealthResult {
  const [health, setHealth] = useState<ApiHealthMap>({});

  // Dependency is a stable string signature so identity churn in `configs`
  // (e.g. a parent re-mapping the array) does not restart the poller.
  const signature = configs.map((c) => c.name).join('|');

  useEffect(() => {
    if (configs.length === 0) return;
    let cancelled = false;

    const runChecks = async (force: boolean) => {
      const entries = await Promise.all(
        configs.map(async (cfg) => {
          const result = await checkApiHealth(cfg, { force });
          return [cfg.name, result] as const;
        }),
      );
      if (!cancelled) {
        setHealth(Object.fromEntries(entries));
      }
    };

    // Initial probe immediately on mount / signature change.
    void runChecks(false);

    const id = setInterval(() => {
      void runChecks(false);
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return {
    health,
    refresh: () => {
      clearHealthCache();
      // Re-run synchronously: trigger a state update via a fresh effect
      // cycle by toggling signature is awkward, so just probe directly.
      void Promise.all(
        configs.map(async (cfg) => {
          const result = await checkApiHealth(cfg, { force: true });
          return [cfg.name, result] as const;
        }),
      ).then((entries) => {
        setHealth(Object.fromEntries(entries));
      });
    },
  };
}
