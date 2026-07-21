/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { isApiError, isStructuredError } from './quotaErrorDetection.js';
import { AuthType } from '../core/contentGenerator.js';

// Free Tier message functions
const RATE_LIMIT_ERROR_MESSAGE_USE_GEMINI =
  '\nPlease wait and try again later. To increase your limits, request a quota increase through AI Studio, or switch to another /auth method';
const RATE_LIMIT_ERROR_MESSAGE_VERTEX =
  '\nPlease wait and try again later. To increase your limits, request a quota increase through Vertex, or switch to another /auth method';
const RATE_LIMIT_ERROR_MESSAGE_DEFAULT =
  '\nPossible quota limitations in place or slow response times detected. Please wait and try again later.';

function getRateLimitMessage(authType?: AuthType): string {
  switch (authType) {
    case AuthType.USE_GEMINI:
      return RATE_LIMIT_ERROR_MESSAGE_USE_GEMINI;
    case AuthType.USE_VERTEX_AI:
      return RATE_LIMIT_ERROR_MESSAGE_VERTEX;
    default:
      return RATE_LIMIT_ERROR_MESSAGE_DEFAULT;
  }
}

/**
 * Checks if a URL points to a local endpoint (localhost or private IP range).
 */
function isLocalEndpoint(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;

    // Check for localhost
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]'
    ) {
      return true;
    }

    // Check for private IP ranges
    if (hostname.startsWith('10.')) return true;
    if (hostname.startsWith('172.')) {
      const second = parseInt(hostname.split('.')[1] ?? '', 10);
      if (second >= 16 && second <= 31) return true;
    }
    if (hostname.startsWith('192.168.')) return true;

    return false;
  } catch {
    return false;
  }
}

/**
 * Checks if a string contains a connection error pattern.
 */
function containsConnectionErrorPattern(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('fetch failed') ||
    lower.includes('connection refused') ||
    lower.includes('connection error') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('eai_again') ||
    lower.includes('ehostunreach') ||
    lower.includes('enetunreach') ||
    lower.includes('enotfound')
  );
}

/**
 * Detects if an error is a connection error (e.g., fetch failed, connection refused).
 */
function isConnectionError(error: unknown): boolean {
  if (typeof error === 'string') {
    return containsConnectionErrorPattern(error);
  }
  if (error instanceof Error) {
    // Check the error message itself
    if (containsConnectionErrorPattern(error.message)) {
      return true;
    }
    // Also check the cause (e.g., APIConnectionError from OpenAI SDK wraps fetch errors)
    if (error.cause) {
      if (typeof error.cause === 'string') {
        return containsConnectionErrorPattern(error.cause);
      }
      if (error.cause instanceof Error) {
        return containsConnectionErrorPattern(error.cause.message);
      }
      if (typeof error.cause === 'object' && 'message' in error.cause) {
        return containsConnectionErrorPattern(String(error.cause.message));
      }
    }
  }
  return false;
}

export function parseAndFormatApiError(
  error: unknown,
  authType?: AuthType,
  baseUrl?: string,
): string {
  // Check for connection errors to local endpoints - give more helpful message
  if (baseUrl && isLocalEndpoint(baseUrl) && isConnectionError(error)) {
    return `[API Error: Cannot connect to local model at ${baseUrl}.\nThe model server may not be running. Please start it with sparkrun or select another model with /model.]`;
  }

  if (isStructuredError(error)) {
    // Qwen OAuth quota errors have their own user-friendly message; don't wrap them
    if (
      error.message.startsWith('Qwen OAuth quota exceeded:') ||
      error.message.startsWith('Qwen OAuth free tier has been discontinued')
    ) {
      return error.message;
    }

    let text = `[API Error: ${error.message}]`;
    if (error.status === 429) {
      text += getRateLimitMessage(authType);
    }
    return text;
  }

  // The error message might be a string containing a JSON object.
  if (typeof error === 'string') {
    const jsonStart = error.indexOf('{');
    if (jsonStart === -1) {
      return `[API Error: ${error}]`; // Not a JSON error, return as is.
    }

    const jsonString = error.substring(jsonStart);

    try {
      const parsedError = JSON.parse(jsonString) as unknown;
      if (isApiError(parsedError)) {
        let finalMessage = parsedError.error.message;
        try {
          // See if the message is a stringified JSON with another error
          const nestedError = JSON.parse(finalMessage) as unknown;
          if (isApiError(nestedError)) {
            finalMessage = nestedError.error.message;
          }
        } catch (_e) {
          // It's not a nested JSON error, so we just use the message as is.
        }
        const statusText = parsedError.error.status
          ? ` (Status: ${parsedError.error.status})`
          : '';
        let text = `[API Error: ${finalMessage}${statusText}]`;
        if (parsedError.error.code === 429) {
          text += getRateLimitMessage(authType);
        }
        return text;
      }
    } catch (_e) {
      // Not a valid JSON, fall through and return the original message.
    }
    return `[API Error: ${error}]`;
  }

  return '[API Error: An unknown error occurred.]';
}
