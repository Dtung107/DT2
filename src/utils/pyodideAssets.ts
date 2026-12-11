// Pure shared URL, MIME, validation, and timeout helpers for offline/online Pyodide WASM assets

export const PYODIDE_VERSION = '0.26.4';
export const PYODIDE_CDN_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
export const PYODIDE_SCRIPT_URL = `${PYODIDE_CDN_BASE}pyodide.js`;
export const PYODIDE_MJS_URL = `${PYODIDE_CDN_BASE}pyodide.mjs`;
export const PYODIDE_ASM_JS_URL = `${PYODIDE_CDN_BASE}pyodide.asm.js`;
export const PYPI_WHEEL_PREFIX = 'https://files.pythonhosted.org/packages/';

export const PYODIDE_CORE_FILENAMES = [
  'pyodide.js',
  'pyodide.mjs',
  'pyodide-lock.json',
  'pyodide.asm.js',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
] as const;

const CORE_FILENAME_SET = new Set<string>(PYODIDE_CORE_FILENAMES);

export interface MappedPyodideAssetRequest {
  source: 'local' | 'cdn' | 'pypi';
  filename: string | null;
  isCore: boolean;
  localUrl: string | null;
  cdnUrl: string | null;
  cacheKeyUrl: string;
}

export function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

export function resolveLocalPyodideBaseUrl(locationHref?: string, baseUri?: string): string {
  const candidate = (baseUri || locationHref || '').trim();
  if (!candidate || candidate.startsWith('blob:') || candidate.startsWith('data:')) {
    return '';
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }

    const pathname = parsed.pathname || '/';
    // Worker bundled under /assets/pyodideWorker-*.js or dev /src/workers/pyodideWorker.ts
    const assetsIdx = pathname.indexOf('/assets/');
    if (assetsIdx >= 0) {
      const prefix = pathname.slice(0, assetsIdx) || '';
      return `${parsed.origin}${prefix}/pyodide/`;
    }
    const srcWorkersIdx = pathname.indexOf('/src/workers/');
    if (srcWorkersIdx >= 0) {
      const prefix = pathname.slice(0, srcWorkersIdx) || '';
      return `${parsed.origin}${prefix}/pyodide/`;
    }

    // Main-thread document URL: strip query & hash and resolve ./pyodide/
    const cleanBase = `${parsed.origin}${pathname}`;
    return ensureTrailingSlash(new URL('pyodide/', cleanBase).href);
  } catch {
    return '';
  }
}

export function inferPyodideContentType(url: string): string {
  const lower = url.toLowerCase().split('?')[0].split('#')[0];
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.zip') || lower.endsWith('.whl')) return 'application/zip';
  return 'application/octet-stream';
}

export function isCorePyodideFilename(filename: string | null | undefined): boolean {
  if (!filename) return false;
  const clean = filename.split('?')[0].split('#')[0].replace(/^\/+/, '');
  return CORE_FILENAME_SET.has(clean);
}

export function stripQueryAndHash(url: string): string {
  return url.split('?')[0].split('#')[0];
}

export function mapPyodideAssetRequest(
  rawUrl: string,
  localBaseUrl?: string | null
): MappedPyodideAssetRequest | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;

  const cleanLocalBase = localBaseUrl ? ensureTrailingSlash(localBaseUrl) : '';
  const cleanUrl = stripQueryAndHash(rawUrl);

  if (cleanLocalBase && rawUrl.startsWith(cleanLocalBase)) {
    const rel = cleanUrl.slice(cleanLocalBase.length).replace(/^\/+/, '');
    if (!rel) return null;
    const isCore = isCorePyodideFilename(rel);
    const cdnUrl = `${PYODIDE_CDN_BASE}${rel}`;
    return {
      source: 'local',
      filename: rel,
      isCore,
      localUrl: `${cleanLocalBase}${rel}`,
      cdnUrl,
      cacheKeyUrl: cdnUrl,
    };
  }

  if (rawUrl.startsWith(PYODIDE_CDN_BASE)) {
    const rel = cleanUrl.slice(PYODIDE_CDN_BASE.length).replace(/^\/+/, '');
    if (!rel) return null;
    const isCore = isCorePyodideFilename(rel);
    return {
      source: 'cdn',
      filename: rel,
      isCore,
      localUrl: cleanLocalBase ? `${cleanLocalBase}${rel}` : null,
      cdnUrl: rawUrl,
      cacheKeyUrl: `${PYODIDE_CDN_BASE}${rel}`,
    };
  }

  if (rawUrl.startsWith(PYPI_WHEEL_PREFIX) && cleanUrl.endsWith('.whl')) {
    return {
      source: 'pypi',
      filename: cleanUrl.slice(cleanUrl.lastIndexOf('/') + 1) || null,
      isCore: false,
      localUrl: null,
      cdnUrl: rawUrl,
      cacheKeyUrl: rawUrl,
    };
  }

  return null;
}

export function isCorePyodideAssetUrl(url: string, localBaseUrl?: string | null): boolean {
  const mapped = mapPyodideAssetRequest(url, localBaseUrl);
  return !!mapped?.isCore;
}

export function needsContentTypeRewrite(
  url: string,
  actualContentType: string | null | undefined
): boolean {
  const lowerUrl = stripQueryAndHash(url).toLowerCase();
  const actual = (actualContentType || '').toLowerCase();
  if (lowerUrl.endsWith('.wasm')) return !actual.includes('application/wasm');
  if (lowerUrl.endsWith('.js') || lowerUrl.endsWith('.mjs')) {
    return !actual.includes('javascript');
  }
  if (lowerUrl.endsWith('.json')) return !actual.includes('json');
  return false;
}

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  const lower = (contentType || '').toLowerCase();
  return lower.includes('text/html') || lower.includes('application/xhtml+xml');
}

export function validatePyodideAssetBytes(filenameOrUrl: string, buffer: ArrayBuffer): boolean {
  if (!buffer || buffer.byteLength === 0) return false;
  const clean = stripQueryAndHash(filenameOrUrl).toLowerCase();
  const view = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 256));

  if (clean.endsWith('.wasm')) {
    // WebAssembly binary magic: \0asm
    return (
      buffer.byteLength >= 8 &&
      view[0] === 0x00 &&
      view[1] === 0x61 &&
      view[2] === 0x73 &&
      view[3] === 0x6d
    );
  }

  if (clean.endsWith('.zip') || clean.endsWith('.whl')) {
    // ZIP/Wheel local file header: PK (0x50, 0x4b)
    return buffer.byteLength >= 4 && view[0] === 0x50 && view[1] === 0x4b;
  }

  // Decode leading ASCII bytes to guard against HTML SPA fallback pages (e.g. <!DOCTYPE html>)
  let headText = '';
  for (let i = 0; i < view.length; i++) {
    headText += String.fromCharCode(view[i]);
  }
  const trimmed = headText.trimStart().toLowerCase();
  if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
    return false;
  }

  if (clean.endsWith('.json')) {
    return trimmed.startsWith('{') || trimmed.startsWith('[');
  }

  return true;
}

export async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  if (typeof AbortController === 'undefined' || timeoutMs <= 0) {
    return fetcher(input, init);
  }

  const controller = new AbortController();
  const externalSignal = init?.signal;

  if (externalSignal?.aborted) {
    controller.abort((externalSignal as any).reason);
    return fetcher(input, { ...init, signal: controller.signal });
  }

  const onExternalAbort = () => controller.abort((externalSignal as any)?.reason);
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Fetch timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetcher(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
