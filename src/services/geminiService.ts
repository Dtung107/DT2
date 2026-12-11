import { AIDebugResult } from '../types';
import {
  getApiUrl,
  getApiBaseUrl,
  isMobileOrApk,
  fetchWithTimeout,
  wakeBackendServer,
  hasReachablePublicBackendOnApk,
} from '../utils/apiConfig';
import {
  getGoogleOAuthAccessToken,
  clearGoogleOAuthAccessToken,
  getCurrentFirebaseUser,
  hasGoogleProviderSignedIn,
} from './firebaseService';
import {
  DIRECT_GEMINI_MODELS,
  GeminiStrategyDecision,
  selectGeminiAuthStrategy,
  buildDirectGeminiGenerateUrl,
  buildDirectGeminiModelsListUrl,
  buildDirectGeminiHeaders,
  normalizeDirectChatContents,
  extractTextFromGeminiPayload,
  parseTaggedDebugOutput,
  buildDirectChatSystemInstruction,
  buildDirectDebugPrompt,
  buildDirectExplainPrompt,
  classifyDirectGeminiError,
} from '../utils/geminiDirect';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp?: number;
}

export interface AnalysisRequestOptions {
  context?: string;
  question?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface BatchAnalysisTask {
  id: string;
  type: 'debug' | 'explain';
  code: string;
  errorOutput?: string;
  question?: string;
  context?: string;
}

export interface BatchAnalysisOutcome {
  id: string;
  type: 'debug' | 'explain';
  debugResult?: AIDebugResult;
  explanation?: string;
  cached?: boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const ANALYSIS_CACHE_MAX = 40;
const ANALYSIS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const BATCH_WINDOW_MS = 45;
const MAX_BATCH_SIZE = 6;

const debugCache = new Map<string, CacheEntry<AIDebugResult>>();
const explainCache = new Map<string, CacheEntry<string>>();
const inFlightDebugPromises = new Map<string, Promise<AIDebugResult>>();
const inFlightExplainPromises = new Map<string, Promise<string>>();

interface ActiveDebugStreamEntry {
  promise: Promise<AIDebugResult>;
  listeners: Set<(partial: AIDebugResult) => void>;
  latestPartial: AIDebugResult | null;
}

const inFlightDebugStreams = new Map<string, ActiveDebugStreamEntry>();

interface PendingBatchItem {
  cacheKey: string;
  task: BatchAnalysisTask;
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

let pendingBatchQueue: PendingBatchItem[] = [];
let batchFlushTimer: ReturnType<typeof setTimeout> | null = null;

function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(36)}_${(h1 >>> 0).toString(36)}`;
}

function buildAnalysisCacheKey(
  kind: 'debug' | 'explain',
  code: string,
  extra = '',
  context = ''
): string {
  const base = getApiBaseUrl();
  const key = getSavedGeminiApiKey();
  const oauth = getGoogleOAuthAccessToken();
  const uid = getCurrentFirebaseUser()?.uid || '';
  const authTag = key ? `k:${key.slice(-6)}` : oauth ? `g:${uid || oauth.slice(-6)}` : 'default';
  const payload = `${kind}|${base}|${authTag}|${code}|${extra}|${context}`;
  return `${kind}:${hashString(payload)}:${code.length}`;
}

function getFromCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  // LRU promotion
  map.delete(key);
  map.set(key, entry);
  return entry.value;
}

function setInCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= ANALYSIS_CACHE_MAX) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, {
    value,
    expiresAt: Date.now() + ANALYSIS_CACHE_TTL_MS,
  });
}

export function clearGeminiAnalysisCache(): void {
  debugCache.clear();
  explainCache.clear();
}

export function pruneExpiredGeminiCache(): number {
  const now = Date.now();
  let removed = 0;
  for (const [k, v] of debugCache) {
    if (now > v.expiresAt) {
      debugCache.delete(k);
      removed++;
    }
  }
  for (const [k, v] of explainCache) {
    if (now > v.expiresAt) {
      explainCache.delete(k);
      removed++;
    }
  }
  return removed;
}

export function getGeminiCacheStats(): { debugEntries: number; explainEntries: number } {
  return {
    debugEntries: debugCache.size,
    explainEntries: explainCache.size,
  };
}

function normalizeDebugResult(data: any, fallbackCode: string, isPartial = false): AIDebugResult {
  const parsedLine =
    typeof data?.lineNumber === 'number' && data.lineNumber > 0 ? data.lineNumber : undefined;
  return {
    summary: data?.summary || (isPartial ? '' : 'Đã phân tích mã nguồn.'),
    errorType: data?.errorType || (isPartial ? '' : 'Syntax / Logic Issue'),
    lineNumber: parsedLine,
    explanation: data?.explanation || (isPartial ? '' : 'Không có giải thích chi tiết.'),
    fixedCode: data?.fixedCode || fallbackCode,
    suggestions: Array.isArray(data?.suggestions) ? data.suggestions : [],
  };
}

function buildFriendlyNetworkError(err: any): Error {
  const msg = err?.message || String(err || '');
  const isTimeout = err?.name === 'AbortError' || msg.includes('AbortError') || msg.includes('timed out');
  const isNet =
    isTimeout ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError') ||
    msg.includes('Load failed');

  if (isNet) {
    if (isMobileOrApk()) {
      return new Error(
        isTimeout
          ? 'Hết thời gian chờ phản hồi từ Gemini AI. Vui lòng kiểm tra mạng và thử lại.'
          : 'Không thể kết nối tới dịch vụ Gemini AI. Hãy kiểm tra Internet hoặc đăng nhập Google / nhập Khóa Gemini API cá nhân.'
      );
    }
    return new Error(
      isTimeout
        ? 'Hết thời gian chờ phản hồi từ máy chủ AI. Vui lòng thử lại sau giây lát.'
        : 'Không thể kết nối tới máy chủ Backend. Vui lòng kiểm tra lại kết nối mạng.'
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onPayload: (payload: any) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.replace(/^data:\s*/, ''));
    if (dataLines.length === 0) return;

    const jsonStr = dataLines.join('\n');
    let payload: any = null;
    try {
      payload = JSON.parse(jsonStr);
    } catch {
      return;
    }
    onPayload(payload);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() || '';
    for (const frame of frames) {
      dispatchFrame(frame);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const frame of buffer.split(/\r?\n\r?\n/)) {
      if (frame.trim()) dispatchFrame(frame);
    }
  }
}

export function getSavedGeminiApiKey(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('pydroid_gemini_api_key') || '';
}

export function saveGeminiApiKey(key: string): void {
  if (typeof window === 'undefined') return;
  if (key && key.trim()) {
    localStorage.setItem('pydroid_gemini_api_key', key.trim());
  } else {
    localStorage.removeItem('pydroid_gemini_api_key');
  }
  clearGeminiAnalysisCache();
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = getSavedGeminiApiKey();
  if (key) {
    headers['x-gemini-api-key'] = key;
  }
  return headers;
}

type DirectCredential = { type: 'oauth'; token: string } | { type: 'apiKey'; token: string };

function resolveCurrentGeminiStrategy(): GeminiStrategyDecision {
  const isApk = isMobileOrApk();
  const hasBackend = !isApk || hasReachablePublicBackendOnApk();
  const isStandaloneApk = isApk && !hasReachablePublicBackendOnApk();

  return selectGeminiAuthStrategy({
    savedApiKey: getSavedGeminiApiKey(),
    googleAccessToken: getGoogleOAuthAccessToken(),
    hasReachableBackend: hasBackend,
    isStandaloneApk,
    isGoogleSignedIn: hasGoogleProviderSignedIn(getCurrentFirebaseUser()),
  });
}

function getDirectCredentialOrThrow(strategy: GeminiStrategyDecision): DirectCredential | null {
  if (strategy.mode === 'google_oauth') {
    return { type: 'oauth', token: strategy.accessToken };
  }
  if (strategy.mode === 'direct_key') {
    return { type: 'apiKey', token: strategy.apiKey };
  }
  if (strategy.mode === 'missing_auth') {
    if (strategy.reason === 'google_needs_reauth') {
      throw new Error(
        'GOOGLE_AI_REAUTH_REQUIRED: Bạn đã đăng nhập Google nhưng phiên cấp quyền Gemini AI cần được kích hoạt lại. Hãy bấm "Kết nối lại Google AI" hoặc nhập Khóa API cá nhân.'
      );
    }
    throw new Error(
      'AI_AUTH_REQUIRED: Vui lòng đăng nhập bằng tài khoản Google (hoặc nhập Khóa Gemini API cá nhân) để sử dụng Trợ lý AI.'
    );
  }
  return null;
}

async function executeDirectGeminiGenerate(params: {
  credential: DirectCredential;
  contents: { role: 'user' | 'model'; parts: { text: string }[] }[];
  systemInstruction?: string;
  temperature?: number;
  signal?: AbortSignal;
}): Promise<string> {
  let lastError: Error | null = null;

  for (let i = 0; i < DIRECT_GEMINI_MODELS.length; i++) {
    const model = DIRECT_GEMINI_MODELS[i];
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const url = buildDirectGeminiGenerateUrl(model, false);
    const body: Record<string, any> = {
      contents: params.contents,
      generationConfig: {
        temperature: params.temperature ?? 0.3,
      },
    };
    if (params.systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: params.systemInstruction }],
      };
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: buildDirectGeminiHeaders(params.credential),
          body: JSON.stringify(body),
          signal: params.signal,
        },
        45000
      );
    } catch (err: any) {
      if (params.signal?.aborted) throw err;
      throw buildFriendlyNetworkError(err);
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const classified = classifyDirectGeminiError(
        response.status,
        errorText,
        params.credential.type
      );
      if (classified.shouldClearOAuthToken) {
        clearGoogleOAuthAccessToken();
      }
      lastError = new Error(classified.message);
      if (classified.retryNextModel && i < DIRECT_GEMINI_MODELS.length - 1) {
        continue;
      }
      throw lastError;
    }

    const payload = await response.json().catch(() => ({}));
    const text = extractTextFromGeminiPayload(payload);
    if (text.trim()) {
      return text;
    }
    lastError = new Error('Gemini AI không trả về nội dung.');
  }

  throw lastError || new Error('Không thể nhận phản hồi từ Gemini AI.');
}

async function executeDirectGeminiStream(params: {
  credential: DirectCredential;
  contents: { role: 'user' | 'model'; parts: { text: string }[] }[];
  systemInstruction?: string;
  temperature?: number;
  signal?: AbortSignal;
  onDelta: (delta: string, accumulated: string) => void;
}): Promise<string> {
  let lastError: Error | null = null;

  for (let i = 0; i < DIRECT_GEMINI_MODELS.length; i++) {
    const model = DIRECT_GEMINI_MODELS[i];
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const url = buildDirectGeminiGenerateUrl(model, true);
    const body: Record<string, any> = {
      contents: params.contents,
      generationConfig: {
        temperature: params.temperature ?? 0.4,
      },
    };
    if (params.systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: params.systemInstruction }],
      };
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            ...buildDirectGeminiHeaders(params.credential),
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(body),
          signal: params.signal,
        },
        45000
      );
    } catch (err: any) {
      if (params.signal?.aborted) throw err;
      throw buildFriendlyNetworkError(err);
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const classified = classifyDirectGeminiError(
        response.status,
        errorText,
        params.credential.type
      );
      if (classified.shouldClearOAuthToken) {
        clearGoogleOAuthAccessToken();
      }
      lastError = new Error(classified.message);
      if (classified.retryNextModel && i < DIRECT_GEMINI_MODELS.length - 1) {
        continue;
      }
      throw lastError;
    }

    const ct = response.headers.get('content-type') || '';
    if (ct.includes('application/json') || !response.body) {
      const payload = await response.json().catch(() => ({}));
      const text = extractTextFromGeminiPayload(payload);
      if (text.trim()) {
        params.onDelta(text, text);
        return text;
      }
    } else {
      let accumulated = '';
      await consumeSseStream(response.body, (payload) => {
        if (payload?.error) {
          const classified = classifyDirectGeminiError(
            payload.error.code || 500,
            JSON.stringify(payload),
            params.credential.type
          );
          if (classified.shouldClearOAuthToken) {
            clearGoogleOAuthAccessToken();
          }
          throw new Error(classified.message);
        }
        const chunk = extractTextFromGeminiPayload(payload);
        if (chunk) {
          accumulated += chunk;
          params.onDelta(chunk, accumulated);
        }
      });

      if (accumulated.trim()) {
        return accumulated;
      }
    }

    // Fallback to non-streaming call on the same model if SSE yielded no text
    if (!params.signal?.aborted) {
      const fallbackText = await executeDirectGeminiGenerate({
        credential: params.credential,
        contents: params.contents,
        systemInstruction: params.systemInstruction,
        temperature: params.temperature,
        signal: params.signal,
      });
      if (fallbackText.trim()) {
        params.onDelta(fallbackText, fallbackText);
        return fallbackText;
      }
    }
  }

  throw lastError || new Error('Gemini AI không trả về nội dung.');
}

async function validateDirectGeminiApiKey(trimmedKey: string): Promise<{
  valid: boolean;
  message?: string;
  error?: string;
  model?: string;
  isConnectionError?: boolean;
}> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      buildDirectGeminiModelsListUrl(),
      {
        method: 'GET',
        headers: {
          'x-goog-api-key': trimmedKey,
        },
      },
      15000
    );
  } catch {
    return {
      valid: false,
      isConnectionError: true,
      error: 'Không thể kết nối tới Google Gemini API. Vui lòng kiểm tra kết nối Internet.',
    };
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const classified = classifyDirectGeminiError(response.status, errorText, 'apiKey');
    return {
      valid: false,
      error: classified.message,
    };
  }

  const data = await response.json().catch(() => ({}));
  const firstModel = Array.isArray(data?.models) ? data.models[0]?.name : undefined;
  return {
    valid: true,
    message: 'Khóa Gemini API hợp lệ và sẵn sàng sử dụng trực tiếp!',
    model: typeof firstModel === 'string' ? firstModel.replace(/^models\//, '') : undefined,
  };
}

/**
 * Validates a Gemini API Key via direct Google REST on standalone APK (or fallback),
 * or via /api/gemini/validate when a backend server is reachable.
 */
export async function validateGeminiApiKey(apiKey: string): Promise<{
  valid: boolean;
  message?: string;
  error?: string;
  model?: string;
  isConnectionError?: boolean;
}> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return { valid: false, error: 'Khóa API không được để trống.' };
  }

  if (isMobileOrApk() && !hasReachablePublicBackendOnApk()) {
    return await validateDirectGeminiApiKey(trimmedKey);
  }

  const endpoint = getApiUrl('/api/gemini/validate');
  let response: Response;
  try {
    response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: trimmedKey }),
      },
      22000
    );
  } catch {
    return await validateDirectGeminiApiKey(trimmedKey);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return await validateDirectGeminiApiKey(trimmedKey);
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.valid) {
    return {
      valid: false,
      error: data.error || `Khóa API không hợp lệ hoặc thiếu quyền hạn (HTTP ${response.status}).`,
    };
  }

  return {
    valid: true,
    message: data.message || 'Khóa Gemini API hợp lệ và sẵn sàng sử dụng!',
    model: data.model,
  };
}

let lastAiWarmAt = 0;
let inflightAiWarm: Promise<boolean> | null = null;

/**
 * Silently wakes/warms the backend AI server when the Assistant modal opens
 * if using server_proxy mode.
 */
export function prewarmAIServer(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  const strategy = resolveCurrentGeminiStrategy();
  if (strategy.mode !== 'server_proxy') {
    return Promise.resolve(strategy.mode === 'google_oauth' || strategy.mode === 'direct_key');
  }
  if (isMobileOrApk() && !hasReachablePublicBackendOnApk()) {
    return Promise.resolve(false);
  }
  const now = Date.now();
  if (now - lastAiWarmAt < 40_000) {
    return Promise.resolve(true);
  }
  if (inflightAiWarm) {
    return inflightAiWarm;
  }
  inflightAiWarm = fetchWithTimeout(
    getApiUrl('/api/health'),
    { method: 'GET', cache: 'no-store' },
    10000
  )
    .then((res) => {
      if (res.ok) {
        lastAiWarmAt = Date.now();
        return true;
      }
      return false;
    })
    .catch(() => false)
    .finally(() => {
      inflightAiWarm = null;
    });
  return inflightAiWarm;
}

/**
 * AI Status Check
 * Resolves Google OAuth, personal Gemini API key, or backend server status cleanly.
 */
export async function checkAIServerStatus(): Promise<{
  online: boolean;
  message: string;
  source: 'server' | 'google_oauth' | 'direct_key' | 'none';
  reason?: 'google_needs_reauth' | 'needs_signin_or_key';
}> {
  const strategy = resolveCurrentGeminiStrategy();

  if (strategy.mode === 'google_oauth') {
    const email = getCurrentFirebaseUser()?.email;
    return {
      online: true,
      source: 'google_oauth',
      message: email
        ? `Gemini AI sẵn sàng qua Google (${email})`
        : 'Gemini AI sẵn sàng qua tài khoản Google',
    };
  }

  if (strategy.mode === 'direct_key') {
    return {
      online: true,
      source: 'direct_key',
      message: 'Gemini AI sẵn sàng bằng Khóa API cá nhân (Kết nối trực tiếp)',
    };
  }

  if (strategy.mode === 'missing_auth') {
    return {
      online: false,
      source: 'none',
      reason: strategy.reason,
      message:
        strategy.reason === 'google_needs_reauth'
          ? 'Đã đăng nhập Google — chạm để kích hoạt lại quyền Gemini AI'
          : 'Đăng nhập Google hoặc nhập Khóa API để dùng Trợ lý AI',
    };
  }

  try {
    const key = getSavedGeminiApiKey();
    const headers: Record<string, string> = {};
    if (key) {
      headers['x-gemini-api-key'] = key;
    }
    const timeoutMs = isMobileOrApk() && hasReachablePublicBackendOnApk() ? 45000 : 10000;
    const res = await fetchWithTimeout(
      getApiUrl('/api/engine/status'),
      {
        headers,
      },
      timeoutMs
    );
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      if (data.status === 'online') {
        return {
          online: true,
          message: data?.gemini?.available
            ? 'Máy chủ AI đang hoạt động bình thường'
            : 'Máy chủ đang online (chưa có khóa Gemini mặc định)',
          source: 'server',
        };
      }
    }
  } catch {}

  return {
    online: false,
    message: 'Máy chủ AI tạm thời không phản hồi',
    source: 'none',
  };
}

async function executeSingleDebugRequest(
  code: string,
  errorOutput: string,
  context?: string
): Promise<AIDebugResult> {
  const strategy = resolveCurrentGeminiStrategy();
  const credential = getDirectCredentialOrThrow(strategy);

  if (credential) {
    const prompt = buildDirectDebugPrompt(code, errorOutput, context);
    const raw = await executeDirectGeminiGenerate({
      credential,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      systemInstruction:
        'Bạn là chuyên gia gỡ lỗi Python hàng đầu của Pydroid 3 Web. Luôn trả lời đúng định dạng các thẻ <<<ERRORTYPE>>>... bằng tiếng Việt.',
      temperature: 0.2,
    });
    const parsed = parseTaggedDebugOutput(raw, code);
    return normalizeDebugResult(parsed, code);
  }

  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/gemini/debug'), {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ code, errorOutput, context }),
    });
  } catch (err: any) {
    throw buildFriendlyNetworkError(err);
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Lỗi gọi Gemini AI (${response.status})`);
  }

  const data = await response.json();
  return normalizeDebugResult(data, code);
}

async function executeSingleExplainRequest(code: string, question?: string): Promise<string> {
  const strategy = resolveCurrentGeminiStrategy();
  const credential = getDirectCredentialOrThrow(strategy);

  if (credential) {
    const prompt = buildDirectExplainPrompt(code, question);
    return await executeDirectGeminiGenerate({
      credential,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      systemInstruction:
        'Bạn là giảng viên Python chuyên nghiệp của Pydroid 3 Web. Hãy giải thích rõ ràng, có cấu trúc, dễ đọc trên điện thoại bằng tiếng Việt.',
      temperature: 0.3,
    });
  }

  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/gemini/explain'), {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ code, question }),
    });
  } catch (err: any) {
    throw buildFriendlyNetworkError(err);
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Lỗi gọi Gemini AI (${response.status})`);
  }

  const data = await response.json();
  return data.explanation || '';
}

async function dispatchBatchToServer(items: BatchAnalysisTask[]): Promise<Map<string, any>> {
  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/gemini/analyze-batch'), {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ items }),
    });
  } catch (err: any) {
    throw buildFriendlyNetworkError(err);
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Lỗi xử lý hàng loạt Gemini AI (${response.status})`);
  }

  const data = await response.json();
  const map = new Map<string, any>();
  if (Array.isArray(data?.results)) {
    for (const r of data.results) {
      if (r && r.id) {
        map.set(r.id, r);
      }
    }
  }
  return map;
}

async function flushPendingBatchQueue(): Promise<void> {
  batchFlushTimer = null;
  const batch = pendingBatchQueue.splice(0, MAX_BATCH_SIZE);
  if (batch.length === 0) return;

  // If more items remain beyond MAX_BATCH_SIZE, schedule next flush right away
  if (pendingBatchQueue.length > 0) {
    batchFlushTimer = setTimeout(flushPendingBatchQueue, 0);
  }

  // Fast path: 1 item or non-server_proxy mode runs directly
  const strategy = resolveCurrentGeminiStrategy();
  if (batch.length === 1 || strategy.mode !== 'server_proxy') {
    await Promise.all(
      batch.map(async (entry) => {
        try {
          if (entry.task.type === 'debug') {
            const res = await executeSingleDebugRequest(
              entry.task.code,
              entry.task.errorOutput || '',
              entry.task.context
            );
            setInCache(debugCache, entry.cacheKey, res);
            entry.resolve(res);
          } else {
            const res = await executeSingleExplainRequest(entry.task.code, entry.task.question);
            setInCache(explainCache, entry.cacheKey, res);
            entry.resolve(res);
          }
        } catch (err: any) {
          entry.reject(err instanceof Error ? err : new Error(String(err)));
        }
      })
    );
    return;
  }

  // Batched path: combine 2..MAX_BATCH_SIZE tasks into ONE server Gemini call
  try {
    const resultMap = await dispatchBatchToServer(batch.map((b) => b.task));

    for (const entry of batch) {
      const raw = resultMap.get(entry.task.id);
      if (!raw) {
        // Fallback to single endpoint if a batch item was omitted by the model
        try {
          if (entry.task.type === 'debug') {
            const single = await executeSingleDebugRequest(
              entry.task.code,
              entry.task.errorOutput || '',
              entry.task.context
            );
            setInCache(debugCache, entry.cacheKey, single);
            entry.resolve(single);
          } else {
            const single = await executeSingleExplainRequest(entry.task.code, entry.task.question);
            setInCache(explainCache, entry.cacheKey, single);
            entry.resolve(single);
          }
        } catch (fallbackErr: any) {
          entry.reject(fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr)));
        }
        continue;
      }

      if (entry.task.type === 'debug') {
        const normalized = normalizeDebugResult(raw, entry.task.code);
        setInCache(debugCache, entry.cacheKey, normalized);
        entry.resolve(normalized);
      } else {
        const text = raw.explanation || '';
        setInCache(explainCache, entry.cacheKey, text);
        entry.resolve(text);
      }
    }
  } catch (err: any) {
    const finalErr = err instanceof Error ? err : new Error(String(err));
    for (const entry of batch) {
      entry.reject(finalErr);
    }
  }
}

function enqueueAnalysisTask<T>(cacheKey: string, task: Omit<BatchAnalysisTask, 'id'>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = `${task.type}_${pendingBatchQueue.length}_${Date.now().toString(36)}`;
    pendingBatchQueue.push({
      cacheKey,
      task: { id, ...task },
      resolve,
      reject,
    });

    if (pendingBatchQueue.length >= MAX_BATCH_SIZE) {
      if (batchFlushTimer) {
        clearTimeout(batchFlushTimer);
        batchFlushTimer = null;
      }
      void flushPendingBatchQueue();
    } else if (!batchFlushTimer) {
      batchFlushTimer = setTimeout(() => {
        void flushPendingBatchQueue();
      }, BATCH_WINDOW_MS);
    }
  });
}

/**
 * Explicit Batch Code Analysis
 * Serves cache hits immediately and batches all remaining tasks into a single /api/gemini/analyze-batch call.
 */
export async function requestBatchCodeAnalysis(
  tasks: BatchAnalysisTask[],
  options?: { forceRefresh?: boolean }
): Promise<BatchAnalysisOutcome[]> {
  if (!tasks.length) return [];

  const outcomes = new Map<string, BatchAnalysisOutcome>();
  const misses: { cacheKey: string; task: BatchAnalysisTask }[] = [];

  for (const task of tasks) {
    const extra = task.type === 'debug' ? task.errorOutput || '' : task.question || '';
    const cacheKey = buildAnalysisCacheKey(task.type, task.code, extra, task.context || '');

    if (!options?.forceRefresh) {
      if (task.type === 'debug') {
        const hit = getFromCache(debugCache, cacheKey);
        if (hit) {
          outcomes.set(task.id, { id: task.id, type: 'debug', debugResult: hit, cached: true });
          continue;
        }
      } else {
        const hit = getFromCache(explainCache, cacheKey);
        if (hit !== null) {
          outcomes.set(task.id, { id: task.id, type: 'explain', explanation: hit, cached: true });
          continue;
        }
      }
    }

    misses.push({ cacheKey, task });
  }

  const strategy = resolveCurrentGeminiStrategy();
  if (strategy.mode !== 'server_proxy') {
    for (const item of misses) {
      if (item.task.type === 'debug') {
        const normalized = await executeSingleDebugRequest(
          item.task.code,
          item.task.errorOutput || '',
          item.task.context
        );
        setInCache(debugCache, item.cacheKey, normalized);
        outcomes.set(item.task.id, {
          id: item.task.id,
          type: 'debug',
          debugResult: normalized,
          cached: false,
        });
      } else {
        const text = await executeSingleExplainRequest(item.task.code, item.task.question);
        setInCache(explainCache, item.cacheKey, text);
        outcomes.set(item.task.id, {
          id: item.task.id,
          type: 'explain',
          explanation: text,
          cached: false,
        });
      }
    }
    return tasks.map((t) => outcomes.get(t.id)!);
  }

  for (let i = 0; i < misses.length; i += MAX_BATCH_SIZE) {
    const slice = misses.slice(i, i + MAX_BATCH_SIZE);
    const resultMap = await dispatchBatchToServer(slice.map((m) => m.task));

    for (const item of slice) {
      const raw = resultMap.get(item.task.id);
      if (item.task.type === 'debug') {
        const normalized = raw
          ? normalizeDebugResult(raw, item.task.code)
          : await executeSingleDebugRequest(
              item.task.code,
              item.task.errorOutput || '',
              item.task.context
            );
        setInCache(debugCache, item.cacheKey, normalized);
        outcomes.set(item.task.id, {
          id: item.task.id,
          type: 'debug',
          debugResult: normalized,
          cached: false,
        });
      } else {
        const text =
          raw?.explanation ??
          (await executeSingleExplainRequest(item.task.code, item.task.question));
        setInCache(explainCache, item.cacheKey, text);
        outcomes.set(item.task.id, {
          id: item.task.id,
          type: 'explain',
          explanation: text,
          cached: false,
        });
      }
    }
  }

  return tasks.map((t) => outcomes.get(t.id)!);
}

/**
 * AI Debugger (Cached + Micro-Batched + In-Flight Deduplicated)
 * Proxied securely through /api/gemini/debug or /api/gemini/analyze-batch
 */
export async function requestAIDebug(
  code: string,
  errorOutput: string,
  context?: string,
  options?: { forceRefresh?: boolean }
): Promise<AIDebugResult> {
  const cacheKey = buildAnalysisCacheKey('debug', code, errorOutput || '', context || '');

  if (!options?.forceRefresh) {
    const cached = getFromCache(debugCache, cacheKey);
    if (cached) return cached;

    const existing = inFlightDebugPromises.get(cacheKey);
    if (existing) return existing;
  }

  const promise = enqueueAnalysisTask<AIDebugResult>(cacheKey, {
    type: 'debug',
    code,
    errorOutput,
    context,
  }).finally(() => {
    inFlightDebugPromises.delete(cacheKey);
  });

  inFlightDebugPromises.set(cacheKey, promise);
  return promise;
}

/**
 * AI Debugger Streaming Handler (SSE + Cache + In-Flight Stream Deduplication)
 * Streams progressive error summary, explanation, and fixedCode from /api/gemini/debug
 * to drastically lower perceived latency in the AI Studio Debugger.
 */
export async function requestAIDebugStream(
  code: string,
  errorOutput: string,
  onPartial: (partial: AIDebugResult) => void,
  options?: AnalysisRequestOptions
): Promise<AIDebugResult> {
  const context = options?.context || '';
  const cacheKey = buildAnalysisCacheKey('debug', code, errorOutput || '', context);

  if (!options?.forceRefresh) {
    const cached = getFromCache(debugCache, cacheKey);
    if (cached) {
      onPartial(cached);
      return cached;
    }

    const active = inFlightDebugStreams.get(cacheKey);
    if (active) {
      active.listeners.add(onPartial);
      if (active.latestPartial) {
        onPartial(active.latestPartial);
      }
      try {
        return await active.promise;
      } finally {
        active.listeners.delete(onPartial);
      }
    }
  }

  const listeners = new Set<(partial: AIDebugResult) => void>([onPartial]);
  const entry: ActiveDebugStreamEntry = {
    listeners,
    latestPartial: null,
    promise: null as unknown as Promise<AIDebugResult>,
  };

  const emitPartial = (partial: AIDebugResult) => {
    entry.latestPartial = partial;
    for (const cb of entry.listeners) {
      cb(partial);
    }
  };

  const runStream = async (): Promise<AIDebugResult> => {
    const strategy = resolveCurrentGeminiStrategy();
    const credential = getDirectCredentialOrThrow(strategy);

    if (credential) {
      const prompt = buildDirectDebugPrompt(code, errorOutput, options?.context);
      const rawFinal = await executeDirectGeminiStream({
        credential,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        systemInstruction:
          'Bạn là chuyên gia gỡ lỗi Python hàng đầu của Pydroid 3 Web. Luôn trả lời đúng định dạng các thẻ <<<ERRORTYPE>>>... bằng tiếng Việt.',
        temperature: 0.2,
        signal: options?.signal,
        onDelta: (_delta, accumulated) => {
          const parsedPartial = parseTaggedDebugOutput(accumulated, '');
          if (
            parsedPartial.errorType ||
            parsedPartial.summary ||
            parsedPartial.explanation ||
            parsedPartial.fixedCode
          ) {
            emitPartial(normalizeDebugResult(parsedPartial, '', true));
          }
        },
      });
      const parsedFinal = parseTaggedDebugOutput(rawFinal, code);
      const normalizedFinal = normalizeDebugResult(parsedFinal, code);
      setInCache(debugCache, cacheKey, normalizedFinal);
      emitPartial(normalizedFinal);
      return normalizedFinal;
    }

    const headers = getAuthHeaders();
    headers['Accept'] = 'text/event-stream';

    let response: Response;
    try {
      response = await fetchWithTimeout(
        getApiUrl('/api/gemini/debug'),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ code, errorOutput, context: options?.context, stream: true }),
          signal: options?.signal,
        },
        45000
      );
    } catch (err: any) {
      throw buildFriendlyNetworkError(err);
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Lỗi gọi Gemini AI (${response.status})`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      throw new Error(
        'Không thể kết nối đến máy chủ AI Cloud (HTML response). Hãy kiểm tra cấu hình URL máy chủ.'
      );
    }

    // Fallback for JSON-only servers
    if (contentType.includes('application/json') || !response.body) {
      const data = await response.json();
      const normalized = normalizeDebugResult(data, code);
      setInCache(debugCache, cacheKey, normalized);
      emitPartial(normalized);
      return normalized;
    }

    let finalResult: AIDebugResult | null = null;

    await consumeSseStream(response.body, (payload) => {
      if (payload?.error) {
        throw new Error(payload.error);
      }

      if (payload?.partial) {
        const partialResult = normalizeDebugResult(payload.partial, '', true);
        emitPartial(partialResult);
      }

      if (payload?.done && payload?.result) {
        finalResult = normalizeDebugResult(payload.result, code);
        emitPartial(finalResult);
      }
    });

    if (!finalResult) {
      finalResult = entry.latestPartial
        ? normalizeDebugResult(entry.latestPartial, code)
        : normalizeDebugResult({}, code);
    }

    setInCache(debugCache, cacheKey, finalResult);
    return finalResult;
  };

  entry.promise = runStream().finally(() => {
    inFlightDebugStreams.delete(cacheKey);
  });

  inFlightDebugStreams.set(cacheKey, entry);
  return entry.promise;
}

/**
 * AI Code Explainer (Cached + Micro-Batched + In-Flight Deduplicated)
 * Proxied securely through /api/gemini/explain or /api/gemini/analyze-batch
 */
export async function requestAIExplain(
  code: string,
  question?: string,
  options?: { forceRefresh?: boolean }
): Promise<string> {
  const cacheKey = buildAnalysisCacheKey('explain', code, question || '', '');

  if (!options?.forceRefresh) {
    const cached = getFromCache(explainCache, cacheKey);
    if (cached !== null) return cached;

    const existing = inFlightExplainPromises.get(cacheKey);
    if (existing) return existing;
  }

  const promise = enqueueAnalysisTask<string>(cacheKey, {
    type: 'explain',
    code,
    question,
  }).finally(() => {
    inFlightExplainPromises.delete(cacheKey);
  });

  inFlightExplainPromises.set(cacheKey, promise);
  return promise;
}

/**
 * AI Code Explainer Streaming Handler (SSE + Cache)
 */
export async function requestAIExplainStream(
  code: string,
  onChunk: (accumulated: string) => void,
  options?: AnalysisRequestOptions
): Promise<string> {
  const question = options?.question || '';
  const cacheKey = buildAnalysisCacheKey('explain', code, question, '');

  if (!options?.forceRefresh) {
    const cached = getFromCache(explainCache, cacheKey);
    if (cached !== null) {
      onChunk(cached);
      return cached;
    }
  }

  const strategy = resolveCurrentGeminiStrategy();
  const credential = getDirectCredentialOrThrow(strategy);
  if (credential) {
    const prompt = buildDirectExplainPrompt(code, options?.question);
    const explanation = await executeDirectGeminiStream({
      credential,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      systemInstruction:
        'Bạn là giảng viên Python chuyên nghiệp của Pydroid 3 Web. Hãy giải thích rõ ràng, có cấu trúc, dễ đọc trên điện thoại bằng tiếng Việt.',
      temperature: 0.3,
      signal: options?.signal,
      onDelta: (_delta, accumulated) => {
        onChunk(accumulated);
      },
    });
    setInCache(explainCache, cacheKey, explanation);
    return explanation;
  }

  const headers = getAuthHeaders();
  headers['Accept'] = 'text/event-stream';

  let response: Response;
  try {
    response = await fetchWithTimeout(
      getApiUrl('/api/gemini/explain'),
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ code, question: options?.question, stream: true }),
        signal: options?.signal,
      },
      45000
    );
  } catch (err: any) {
    throw buildFriendlyNetworkError(err);
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Lỗi gọi Gemini AI (${response.status})`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    throw new Error(
      'Không thể kết nối đến máy chủ AI Cloud (HTML response). Hãy kiểm tra cấu hình URL máy chủ.'
    );
  }

  if (contentType.includes('application/json') || !response.body) {
    const data = await response.json();
    const explanation = data.explanation || '';
    setInCache(explainCache, cacheKey, explanation);
    onChunk(explanation);
    return explanation;
  }

  let accumulated = '';

  await consumeSseStream(response.body, (payload) => {
    if (payload?.chunk) {
      accumulated += payload.chunk;
      onChunk(accumulated);
    } else if (payload?.error) {
      throw new Error(payload.error);
    }
  });

  setInCache(explainCache, cacheKey, accumulated);
  return accumulated;
}

/**
 * AI Chat Assistant (Full text response)
 * Proxied securely through server route /api/gemini/chat
 */
export async function requestAIChat(
  messages: { role: 'user' | 'assistant'; content: string }[],
  currentCode?: string
): Promise<string> {
  const strategy = resolveCurrentGeminiStrategy();
  const credential = getDirectCredentialOrThrow(strategy);
  if (credential) {
    const contents = normalizeDirectChatContents(messages);
    if (contents.length === 0) {
      return 'Xin chào! Tôi có thể giúp gì cho bạn về lập trình Python?';
    }
    return await executeDirectGeminiGenerate({
      credential,
      contents,
      systemInstruction: buildDirectChatSystemInstruction(currentCode),
      temperature: 0.65,
    });
  }

  let response: Response;
  try {
    response = await fetch(getApiUrl('/api/gemini/chat'), {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ messages, currentCode }),
    });
  } catch (err: any) {
    throw buildFriendlyNetworkError(err);
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Lỗi kết nối Trợ lý AI (${response.status})`);
  }

  const data = await response.json();
  return data.reply || 'Xin chào! Tôi có thể giúp gì cho bạn về lập trình Python?';
}

/**
 * AI Chat Streaming Assistant
 * Uses direct Gemini REST (Google OAuth / API Key) or Server-Sent Events via /api/gemini/chat
 */
export async function requestAIChatStream(
  messages: { role: 'user' | 'assistant'; content: string }[],
  onChunk: (chunk: string) => void,
  currentCode?: string,
  options?: {
    signal?: AbortSignal;
    onStatus?: (message: string) => void;
  }
): Promise<string> {
  const strategy = resolveCurrentGeminiStrategy();
  const credential = getDirectCredentialOrThrow(strategy);
  if (credential) {
    const contents = normalizeDirectChatContents(messages);
    if (contents.length === 0) {
      const greeting = 'Xin chào! Tôi có thể giúp gì cho bạn về lập trình Python?';
      onChunk(greeting);
      return greeting;
    }
    options?.onStatus?.(
      credential.type === 'oauth'
        ? 'Đang kết nối Gemini AI bằng tài khoản Google...'
        : 'Đang kết nối trực tiếp tới Gemini AI...'
    );
    return await executeDirectGeminiStream({
      credential,
      contents,
      systemInstruction: buildDirectChatSystemInstruction(currentCode),
      temperature: 0.65,
      signal: options?.signal,
      onDelta: (delta) => {
        onChunk(delta);
      },
    });
  }

  let lastError: any = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let emittedAny = false;
    try {
      const headers = getAuthHeaders();
      headers['Accept'] = 'text/event-stream';

      let response: Response;
      try {
        response = await fetchWithTimeout(
          getApiUrl('/api/gemini/chat'),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ messages, currentCode, stream: true }),
            signal: options?.signal,
          },
          45000
        );
      } catch (err: any) {
        if (options?.signal?.aborted) throw err;
        throw buildFriendlyNetworkError(err);
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const err: any = new Error(
          errorData.error || `Lỗi kết nối Trợ lý AI (${response.status})`
        );
        err.status = response.status;
        throw err;
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        throw new Error(
          'Không thể kết nối đến máy chủ AI Cloud (HTML response). Hãy kiểm tra cấu hình URL máy chủ.'
        );
      }

      let finalReply = '';
      if (contentType.includes('application/json') || !response.body) {
        const data = await response.json().catch(() => ({}));
        finalReply = data.reply || '';
        if (finalReply) {
          emittedAny = true;
          onChunk(finalReply);
        }
      } else {
        await consumeSseStream(response.body, (payload) => {
          if (payload?.chunk) {
            emittedAny = true;
            finalReply += payload.chunk;
            onChunk(payload.chunk);
          } else if (payload?.error) {
            throw new Error(payload.error);
          }
        });
      }

      // If SSE stream closed without chunks or errors (e.g. proxy/WebView buffered SSE), try non-streaming JSON fallback once
      if (!finalReply.trim() && !options?.signal?.aborted) {
        const jsonFallbackRes = await fetchWithTimeout(
          getApiUrl('/api/gemini/chat'),
          {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ messages, currentCode, stream: false }),
            signal: options?.signal,
          },
          30000
        );
        if (!jsonFallbackRes.ok) {
          const errJson = await jsonFallbackRes.json().catch(() => ({}));
          throw new Error(errJson.error || `Lỗi kết nối Trợ lý AI (${jsonFallbackRes.status})`);
        }
        const jsonCt = jsonFallbackRes.headers.get('content-type') || '';
        if (jsonCt.includes('text/html')) {
          throw new Error(
            'Không thể kết nối đến máy chủ AI Cloud (HTML response). Hãy kiểm tra cấu hình URL máy chủ.'
          );
        }
        const fallbackData = await jsonFallbackRes.json().catch(() => ({}));
        if (typeof fallbackData?.reply === 'string' && fallbackData.reply.trim()) {
          finalReply = fallbackData.reply;
          emittedAny = true;
          onChunk(finalReply);
        }
      }

      if (finalReply.trim()) {
        lastAiWarmAt = Date.now();
        return finalReply;
      }
      throw new Error('Máy chủ AI không trả về nội dung.');
    } catch (err: any) {
      lastError = err;
      if (options?.signal?.aborted) {
        throw err;
      }

      const msg = err?.message || String(err || '');
      const isAuthOrQuota =
        msg.includes('API Key') ||
        msg.includes('Khóa') ||
        msg.includes('GOOGLE_AI_REAUTH_REQUIRED') ||
        msg.includes('AI_AUTH_REQUIRED') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('HTML response');

      if (attempt >= 2 || isAuthOrQuota || emittedAny) {
        throw err;
      }

      // Transient cold-start / network / 502-504 error: wake server briefly and retry once automatically
      options?.onStatus?.('Đang đánh thức máy chủ AI & thử kết nối lại...');
      const baseUrl = getApiBaseUrl();
      if (baseUrl) {
        await wakeBackendServer(baseUrl, {
          timeoutMs: 22000,
          onProgress: options?.onStatus,
        }).catch(() => {});
      } else {
        await new Promise((r) => setTimeout(r, 650));
      }
    }
  }

  throw lastError || new Error('Không thể kết nối đến Trợ lý AI lúc này.');
}
