/**
 * @license
 * Copyright 2025 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { vi, describe, expect, it, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

// `{ spy: true }` wraps every export of `node:fs` in a vi.fn() spy that
// passes through to the real implementation by default. We then override
// `readFileSync` per-test to serve fixtures.
vi.mock('node:fs', { spy: true });

const readMock = vi.mocked(readFileSync);

import { parseKeysFile } from './systemKeys.js';

function setKeysFile(content: string): void {
  readMock.mockImplementation((pathArg: unknown) => {
    const p = String(pathArg);
    if (p === '/etc/xtread/keys') return content;
    throw new Error(`ENOENT: ${p}`);
  });
}

describe('parseKeysFile', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    readMock.mockReset();
    // Clear the keys we might set in tests so they don't leak between tests.
    delete process.env['OPENAI_API_KEY'];
    delete process.env['OPENAI_BASE_URL'];
    delete process.env['FOO'];
  });

  afterEach(() => {
    // Restore env without deleting unrelated keys.
    for (const k of Object.keys(process.env)) {
      if (!(k in originalEnv)) delete process.env[k];
    }
    Object.assign(process.env, originalEnv);
  });

  it('returns empty result when no keys file is found', () => {
    readMock.mockImplementation(() => {
      throw new Error('ENOENT');
    });
    const result = parseKeysFile();
    expect(result.apiConfigs).toEqual([]);
    expect(result.envVars).toEqual({});
  });

  it('parses pure legacy KEY=value lines into envVars', () => {
    setKeysFile('FOO=bar\nBAZ=qux\n');
    const result = parseKeysFile();
    expect(result.envVars).toMatchObject({ FOO: 'bar', BAZ: 'qux' });
    expect(result.apiConfigs).toEqual([]);
    expect(process.env['FOO']).toBe('bar');
  });

  it('parses pure [[api]] sections into apiConfigs', () => {
    setKeysFile(`\
[[api]]
name = "OpenAI"
api_key = "sk-abc"
base_url = "https://api.openai.com/v1"
model = "gpt-4o"

[[api]]
name = "Local"
api_key = "ollama"
base_url = "http://localhost:1111/v1"
is_local = true
`);
    const result = parseKeysFile();
    expect(result.apiConfigs).toHaveLength(2);
    expect(result.apiConfigs[0]).toMatchObject({
      name: 'OpenAI',
      apiKey: 'sk-abc',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      isLocal: false,
    });
    expect(result.apiConfigs[1]).toMatchObject({
      name: 'Local',
      apiKey: 'ollama',
      baseUrl: 'http://localhost:1111/v1',
      isLocal: true,
    });
  });

  it('coexists legacy KEY=value with [[api]] sections (the bug fix)', () => {
    // This is the real-world /etc/xtread/keys shape: unquoted legacy lines
    // that are NOT valid TOML by themselves, followed by [[api]] sections.
    setKeysFile(`\
OPENAI_API_KEY=sk-cp-fdcGwhatever
OPENAI_BASE_URL=https://api.minimax.io/v1

# Comment line

[[api]]
name = "DeepSeek V4 Flash — NVFP4 (local)"
api_key = "none"
base_url = "http://localhost:11124/v1"
model = "deepseek-v4-flash-nvfp4"
is_local = true

[[api]]
name = "DeepSeek V4 Flash — BF16 DSpark (local)"
api_key = "none"
base_url = "http://localhost:11122/v1"
model = "deepseek-v4-flash-dspark"
is_local = true
`);
    const result = parseKeysFile();

    // Legacy lines were captured.
    expect(result.envVars).toMatchObject({
      OPENAI_API_KEY: 'sk-cp-fdcGwhatever',
      OPENAI_BASE_URL: 'https://api.minimax.io/v1',
    });
    expect(process.env['OPENAI_API_KEY']).toBe('sk-cp-fdcGwhatever');

    // And the [[api]] sections were also extracted (this is the regression).
    expect(result.apiConfigs).toHaveLength(2);
    expect(result.apiConfigs[0]?.name).toBe(
      'DeepSeek V4 Flash — NVFP4 (local)',
    );
    expect(result.apiConfigs[0]?.isLocal).toBe(true);
    expect(result.apiConfigs[1]?.model).toBe('deepseek-v4-flash-dspark');
  });

  it('does not overwrite existing env vars from the shell', () => {
    process.env['FOO'] = 'from-shell';
    setKeysFile('FOO=from-file\n');
    const result = parseKeysFile();
    // The keys-file value is ignored because the env var is already set.
    expect(result.envVars['FOO']).toBeUndefined();
    expect(process.env['FOO']).toBe('from-shell');
  });

  it('accepts camelCase field aliases', () => {
    setKeysFile(`\
[[api]]
name = "Camel"
apiKey = "k"
baseUrl = "http://x/v1"
isLocal = true
`);
    const result = parseKeysFile();
    expect(result.apiConfigs[0]).toMatchObject({
      name: 'Camel',
      apiKey: 'k',
      baseUrl: 'http://x/v1',
      isLocal: true,
    });
  });

  it('parses requires_auth = false for local models', () => {
    setKeysFile(`\
[[api]]
name = "DS4"
api_key = "none"
base_url = "http://192.168.1.113:11121/v1"
model = "ds4"
is_local = true
requires_auth = false
`);
    const result = parseKeysFile();
    expect(result.apiConfigs).toHaveLength(1);
    expect(result.apiConfigs[0]).toMatchObject({
      name: 'DS4',
      apiKey: 'none',
      baseUrl: 'http://192.168.1.113:11121/v1',
      model: 'ds4',
      isLocal: true,
      requiresAuth: false,
    });
  });

  it('skips entries missing name or apiKey', () => {
    setKeysFile(`\
[[api]]
name = "NoKey"

[[api]]
api_key = "NoName"

[[api]]
name = "Both"
api_key = "k"
`);
    const result = parseKeysFile();
    expect(result.apiConfigs).toHaveLength(1);
    expect(result.apiConfigs[0]?.name).toBe('Both');
  });

  it('stops at the first readable candidate path', () => {
    let calls = 0;
    readMock.mockImplementation((pathArg) => {
      calls++;
      const p = String(pathArg);
      if (p === '/etc/xtread/keys') return 'FOO=bar\n';
      throw new Error(`ENOENT: ${p}`);
    });

    const result = parseKeysFile();
    expect(result.envVars).toMatchObject({ FOO: 'bar' });
    expect(calls).toBe(1);
  });
});
