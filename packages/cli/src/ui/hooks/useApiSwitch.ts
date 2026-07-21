/**
 * @license
 * Copyright 2025 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useState } from 'react';
import { AuthType } from '@xtread-code/xtread-core';
import type { Config } from '@xtread-code/xtread-core';
import type { ApiConfig } from '../../utils/systemKeys.js';

export interface UseApiSwitchResult {
  isApiSwitchDialogOpen: boolean;
  openApiSwitchDialog: () => void;
  closeApiSwitchDialog: () => void;
  switchToApi: (config: ApiConfig) => void;
}

export function useApiSwitch(config: Config | null): UseApiSwitchResult {
  const [isApiSwitchDialogOpen, setIsApiSwitchDialogOpen] = useState(false);

  const openApiSwitchDialog = useCallback(() => {
    setIsApiSwitchDialogOpen(true);
  }, []);

  const closeApiSwitchDialog = useCallback(() => {
    setIsApiSwitchDialogOpen(false);
  }, []);

  const switchToApi = useCallback(
    (cfg: ApiConfig) => {
      if (!config) return;
      config.updateCredentials({
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
        model: cfg.model,
      });
      // Rebuild the underlying ContentGenerator so the new endpoint takes
      // effect immediately. Without this the switch only updates in-memory
      // config and the next prompt still hits the previous endpoint.
      // Fire-and-forget: the dialog closes now, the auth refresh happens
      // in the background. Errors surface on the next prompt.
      void config.refreshAuth(AuthType.USE_OPENAI).catch((err) => {
        // eslint-disable-next-line no-console
        console.error(
          '[api-switch] failed to refresh auth after switching endpoint:',
          err,
        );
      });
      setIsApiSwitchDialogOpen(false);
    },
    [config],
  );

  return {
    isApiSwitchDialogOpen,
    openApiSwitchDialog,
    closeApiSwitchDialog,
    switchToApi,
  };
}
