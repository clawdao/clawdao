/**
 * Tauri Custom Fetch for ai-sdk
 *
 * Wraps Tauri's `proxy_http_request` IPC command as a standard `fetch`
 * implementation. This bypasses browser CORS restrictions in the Tauri
 * WebView by routing all HTTP requests through the Rust backend.
 *
 * Two variants are provided:
 *   - `tauriFetch`        → non-streaming, uses proxy_http_request
 *   - `tauriStreamFetch`  → streaming (SSE), uses proxy_http_request_stream
 */

import { invoke, Channel } from '@tauri-apps/api/core';
import { withLocalEndpoint } from '../http/localEndpoint';

interface ProxyHttpResponse {
  status: number;
  body: string;
}

interface ProxyHttpStreamEvent {
  type: 'headers' | 'data' | 'error' | 'end';
  status?: number;
  contentType?: string;
  chunk?: string;
  message?: string;
}

/**
 * Extract a JSON-serializable body from RequestInit.
 * ai-sdk always sends JSON bodies for chat completions.
 */
async function extractBody(init: RequestInit): Promise<unknown> {
  const body = init.body;
  if (!body) return undefined;

  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }

  if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
    const decoder = new TextDecoder();
    let text: string;
    if (body instanceof ArrayBuffer) {
      text = decoder.decode(body);
    } else {
      text = decoder.decode(body);
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  if (body instanceof FormData || body instanceof URLSearchParams) {
    return body;
  }

  return undefined;
}

/**
 * Normalize headers from RequestInit to a plain Record<string, string>.
 */
function normalizeHeaders(init?: RequestInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!init?.headers) return result;

  if (init.headers instanceof Headers) {
    init.headers.forEach((value, key) => {
      result[key] = value;
    });
  } else if (Array.isArray(init.headers)) {
    for (const [key, value] of init.headers) {
      result[key] = value;
    }
  } else {
    Object.assign(result, init.headers);
  }
  return result;
}

/**
 * Custom fetch implementation that routes through Tauri's Rust proxy.
 * Suitable for non-streaming requests (generateText, embeddings, etc.).
 */
export async function tauriFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === 'string' ? input : input.toString();
  const method = init?.method || 'GET';
  const headers = normalizeHeaders(init);
  const body = init?.body ? await extractBody(init) : undefined;

  const result = await invoke<ProxyHttpResponse>('proxy_http_request', {
    req: withLocalEndpoint({
      url,
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      bodyJson: body,
    }),
  });

  // Reconstruct a standard Web Response from the proxy result.
  const bodyBlob = new Blob([result.body], { type: 'application/json' });

  return new Response(bodyBlob, {
    status: result.status,
    statusText: result.status >= 400 ? 'Error' : 'OK',
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

/**
 * Streaming fetch implementation that routes through Tauri's Rust proxy.
 * Suitable for SSE streaming requests (streamText).
 *
 * Uses Tauri Channel to receive chunks from the Rust backend and pipes
 * them into a browser ReadableStream, which ai-sdk can consume.
 */
export async function tauriStreamFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === 'string' ? input : input.toString();
  const method = init?.method || 'GET';
  const headers = normalizeHeaders(init);
  const body = init?.body ? await extractBody(init) : undefined;

  // Promise that resolves when we receive the HTTP headers from Rust.
  let resolveHeaders: (info: { status: number; contentType?: string }) => void;
  const headersPromise = new Promise<{ status: number; contentType?: string }>((resolve) => {
    resolveHeaders = resolve;
  });

  // Build a ReadableStream that receives chunks via Tauri Channel.
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const channel = new Channel<ProxyHttpStreamEvent>((event) => {
        switch (event.type) {
          case 'headers': {
            resolveHeaders({
              status: event.status ?? 200,
              contentType: event.contentType,
            });
            break;
          }
          case 'data': {
            if (event.chunk !== undefined) {
              controller.enqueue(encoder.encode(event.chunk));
            }
            break;
          }
          case 'error': {
            controller.error(new Error(event.message || 'Stream error'));
            break;
          }
          case 'end': {
            controller.close();
            break;
          }
        }
      });

      invoke('proxy_http_request_stream', {
        req: {
          url,
          method,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
          bodyJson: body,
        },
        onEvent: channel,
      }).catch((err) => {
        controller.error(err);
      });
    },
  });

  // Wait for the headers before constructing the Response.
  const { status, contentType } = await headersPromise;

  const responseHeaders: Record<string, string> = {};
  if (contentType) {
    responseHeaders['Content-Type'] = contentType;
  }

  return new Response(stream as any, {
    status,
    statusText: status >= 400 ? 'Error' : 'OK',
    headers: responseHeaders,
  });
}
