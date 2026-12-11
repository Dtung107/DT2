/**
 * Pure client-side helpers for calling the Gemini REST API directly using either:
 * 1. The user's signed-in Google Account OAuth access token (Authorization: Bearer ...)
 * 2. The user's personal Gemini API Key stored in localStorage (x-goog-api-key: ...)
 *
 * This enables Google Play APK users to sign in with Google and use Gemini AI
 * directly without requiring a private proxy backend.
 */

export const GEMINI_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/generative-language.retriever',
] as const;

export const DIRECT_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
] as const;

export type GeminiAuthMode = 'direct_key' | 'google_oauth' | 'server_proxy' | 'missing_auth';

export type GeminiMissingReason =
  | 'google_needs_reauth'
  | 'needs_signin_or_key';

export interface GeminiStrategyInput {
  savedApiKey: string;
  googleAccessToken: string | null;
  hasReachableBackend: boolean;
  isStandaloneApk: boolean;
  isGoogleSignedIn: boolean;
}

export type GeminiStrategyDecision =
  | { mode: 'direct_key'; apiKey: string }
  | { mode: 'google_oauth'; accessToken: string }
  | { mode: 'server_proxy'; apiKey?: string }
  | { mode: 'missing_auth'; reason: GeminiMissingReason };

export function selectGeminiAuthStrategy(input: GeminiStrategyInput): GeminiStrategyDecision {
  const cleanKey = (input.savedApiKey || '').trim();
  const cleanOAuth = (input.googleAccessToken || '').trim();

  if (cleanKey) {
    if (input.isStandaloneApk || !input.hasReachableBackend) {
      return { mode: 'direct_key', apiKey: cleanKey };
    }
    return { mode: 'server_proxy', apiKey: cleanKey };
  }

  if (cleanOAuth) {
    return { mode: 'google_oauth', accessToken: cleanOAuth };
  }

  if (input.hasReachableBackend) {
    return { mode: 'server_proxy' };
  }

  return {
    mode: 'missing_auth',
    reason: input.isGoogleSignedIn ? 'google_needs_reauth' : 'needs_signin_or_key',
  };
}

export function buildDirectGeminiGenerateUrl(model: string, stream: boolean): string {
  const safeModel = encodeURIComponent(model.trim() || DIRECT_GEMINI_MODELS[0]);
  return stream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;
}

export function buildDirectGeminiModelsListUrl(): string {
  return 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
}

export function buildDirectGeminiHeaders(
  credential: { type: 'oauth'; token: string } | { type: 'apiKey'; token: string }
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (credential.type === 'oauth') {
    headers['Authorization'] = `Bearer ${credential.token}`;
  } else {
    headers['x-goog-api-key'] = credential.token;
  }
  return headers;
}

export interface GeminiRestContent {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export function normalizeDirectChatContents(
  messages: { role: 'user' | 'assistant'; content: string }[]
): GeminiRestContent[] {
  const filtered = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-14);

  const normalized: GeminiRestContent[] = [];
  for (const m of filtered) {
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const text = m.content.trim();
    const last = normalized[normalized.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += `\n\n${text}`;
    } else {
      normalized.push({ role, parts: [{ text }] });
    }
  }

  while (normalized.length > 0 && normalized[0].role !== 'user') {
    normalized.shift();
  }

  return normalized;
}

export function extractTextFromGeminiPayload(payload: any): string {
  if (!payload || !Array.isArray(payload.candidates)) {
    return '';
  }
  const parts = payload.candidates[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('');
}

export interface ParsedDebugPayload {
  summary: string;
  errorType: string;
  lineNumber: number;
  explanation: string;
  fixedCode: string;
  suggestions: string[];
}

export function parseTaggedDebugOutput(raw: string, fallbackCode: string): ParsedDebugPayload {
  const tags = [
    'ERRORTYPE',
    'LINENUMBER',
    'SUMMARY',
    'EXPLANATION',
    'FIXEDCODE',
    'SUGGESTIONS',
  ] as const;

  const extractSection = (tag: string): string => {
    const marker = `<<<${tag}>>>`;
    const startIdx = raw.indexOf(marker);
    if (startIdx === -1) return '';
    const contentStart = startIdx + marker.length;
    let nextIdx = raw.length;
    for (const candidate of tags) {
      if (candidate === tag) continue;
      const idx = raw.indexOf(`<<<${candidate}>>>`, contentStart);
      if (idx !== -1 && idx < nextIdx) {
        nextIdx = idx;
      }
    }
    return raw.slice(contentStart, nextIdx).trim();
  };

  const errorType = extractSection('ERRORTYPE');
  const lineStr = extractSection('LINENUMBER');
  const lineMatch = lineStr.match(/\d+/);
  const lineNumber = lineMatch ? parseInt(lineMatch[0], 10) : 0;
  const summary = extractSection('SUMMARY');
  const explanation = extractSection('EXPLANATION');

  let fixedCode = extractSection('FIXEDCODE');
  if (fixedCode.startsWith('```')) {
    fixedCode = fixedCode.replace(/^```(?:python)?\s*\n?/, '').replace(/\n?```\s*$/, '');
  }

  const rawSuggestions = extractSection('SUGGESTIONS');
  const suggestions = rawSuggestions
    ? rawSuggestions
        .split('\n')
        .map((line) => line.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter(Boolean)
    : [];

  return {
    summary,
    errorType,
    lineNumber,
    explanation,
    fixedCode: fixedCode || fallbackCode,
    suggestions,
  };
}

export function buildDirectChatSystemInstruction(currentCode?: string): string {
  const trimmedCode =
    typeof currentCode === 'string' && currentCode.length > 4000
      ? currentCode.slice(0, 4000)
      : currentCode || '';

  return `Bạn là Trợ lý Lập Trình Python AI của Pydroid 3 Web (môi trường lập trình tối ưu cho Android).
Nhiệm vụ của bạn là hỗ trợ lập trình viên di động:
- Trả lời ngắn gọn, chuẩn xác, dễ đọc trên màn hình điện thoại.
- Cung cấp mã nguồn Python mẫu chuẩn PEP 8 kèm giải thích rõ ràng.
- Hỗ trợ các thư viện: NumPy, Matplotlib, Kivy (cho Android APK), Pyodide, Requests, v.v.
- Khi người dùng gửi mã hoặc hỏi cách làm, luôn đưa ra đoạn mã rõ ràng có khối \`\`\`python ... \`\`\`.
- Luôn giao tiếp bằng tiếng Việt lịch sự, thân thiện và khuyến khích.${
    trimmedCode ? `\n\n[MÃ NGUỒN HIỆN TẠI TRONG EDITOR]:\n\`\`\`python\n${trimmedCode}\n\`\`\`` : ''
  }`;
}

export function buildDirectDebugPrompt(code: string, errorOutput: string, context?: string): string {
  return `Phân tích đoạn mã Python sau và trả lời ĐÚNG theo cấu trúc các thẻ sau (không thêm chữ thừa ngoài thẻ, viết hoàn toàn bằng tiếng Việt):

<<<ERRORTYPE>>>
(Tên loại lỗi ngắn gọn, ví dụ: SyntaxError, NameError, LogicError hoặc Không có lỗi)
<<<LINENUMBER>>>
(Chỉ ghi 1 số nguyên dòng bị lỗi, hoặc 0 nếu không xác định)
<<<SUMMARY>>>
(1 câu tóm tắt ngắn gọn vấn đề)
<<<EXPLANATION>>>
(Giải thích nguyên nhân và cách sửa chi tiết, dễ hiểu bằng tiếng Việt)
<<<FIXEDCODE>>>
(Toàn bộ mã Python hoàn chỉnh đã sửa, viết trực tiếp không bọc markdown \`\`\`)
<<<SUGGESTIONS>>>
- (Mẹo tối ưu 1)
- (Mẹo tối ưu 2)

--- MÃ NGUỒN PYTHON ---
${code}

--- THÔNG BÁO LỖI / TERMINAL OUTPUT ---
${errorOutput || '(Người dùng yêu cầu kiểm tra cú pháp và tối ưu trước khi chạy)'}
${context ? `\n--- NGỮ CẢNH BỔ SUNG: ${context} ---` : ''}`;
}

export function buildDirectExplainPrompt(code: string, question?: string): string {
  return question
    ? `Người dùng có câu hỏi về đoạn mã sau:\nCâu hỏi: "${question}"\n\nMã nguồn:\n${code}`
    : `Hãy giải thích chi tiết cấu trúc, logic hoạt động, thư viện sử dụng và luồng thực thi của đoạn mã Python sau bằng tiếng Việt rõ ràng, dễ hiểu cho người dùng di động:\n\n${code}`;
}

export interface ClassifiedDirectGeminiError {
  kind:
    | 'token_expired'
    | 'insufficient_scope'
    | 'invalid_key'
    | 'quota'
    | 'permission_denied'
    | 'model_unavailable'
    | 'transient'
    | 'other';
  message: string;
  shouldClearOAuthToken: boolean;
  retryNextModel: boolean;
}

export function classifyDirectGeminiError(
  status: number,
  bodyText: string,
  authType: 'oauth' | 'apiKey'
): ClassifiedDirectGeminiError {
  let rawMessage = bodyText || '';
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed?.error?.message) {
      rawMessage = String(parsed.error.message);
    }
  } catch {}

  const lower = rawMessage.toLowerCase();

  if (status === 401 || lower.includes('unauthenticated') || lower.includes('invalid authentication credentials')) {
    return {
      kind: 'token_expired',
      shouldClearOAuthToken: authType === 'oauth',
      retryNextModel: false,
      message:
        authType === 'oauth'
          ? 'GOOGLE_AI_REAUTH_REQUIRED: Phiên cấp quyền Google AI đã hết hạn. Vui lòng bấm "Kết nối lại Google AI" để tiếp tục.'
          : 'Khóa Gemini API không hợp lệ hoặc đã bị thu hồi. Vui lòng kiểm tra lại Khóa API.',
    };
  }

  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
    return {
      kind: 'invalid_key',
      shouldClearOAuthToken: false,
      retryNextModel: false,
      message: 'Khóa Gemini API không hợp lệ (API_KEY_INVALID). Vui lòng kiểm tra lại chuỗi ký tự khóa.',
    };
  }

  if (lower.includes('access_token_scope_insufficient') || lower.includes('insufficient authentication scopes')) {
    return {
      kind: 'insufficient_scope',
      shouldClearOAuthToken: authType === 'oauth',
      retryNextModel: false,
      message:
        'GOOGLE_AI_REAUTH_REQUIRED: Tài khoản Google chưa được cấp quyền truy cập Gemini AI. Hãy bấm "Kết nối lại Google AI" và chấp nhận quyền truy cập.',
    };
  }

  if (status === 403 || lower.includes('permission_denied')) {
    return {
      kind: 'permission_denied',
      shouldClearOAuthToken: false,
      retryNextModel: false,
      message:
        authType === 'oauth'
          ? 'Tài khoản Google này chưa được bật quyền gọi Gemini API trực tiếp (PERMISSION_DENIED). Bạn có thể thử cấp lại quyền Google AI hoặc nhập Khóa Gemini API miễn phí tại aistudio.google.com/apikey.'
          : 'Lỗi xác thực (PERMISSION_DENIED): Khóa Gemini API không có quyền truy cập dịch vụ này.',
    };
  }

  if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      kind: 'quota',
      shouldClearOAuthToken: false,
      retryNextModel: true,
      message:
        authType === 'oauth'
          ? 'Tài khoản Google của bạn tạm thời chạm giới hạn lượt gọi Gemini miễn phí (429). Vui lòng thử lại sau ít phút hoặc dùng Khóa API cá nhân.'
          : 'Khóa Gemini API đã tạm chạm giới hạn lượt gọi (429). Vui lòng thử lại sau ít phút.',
    };
  }

  if (status === 404 || lower.includes('not found') || lower.includes('not supported for generatecontent')) {
    return {
      kind: 'model_unavailable',
      shouldClearOAuthToken: false,
      retryNextModel: true,
      message: rawMessage || `Model Gemini tạm không khả dụng (HTTP ${status}).`,
    };
  }

  if (status === 500 || status === 502 || status === 503 || status === 504 || lower.includes('unavailable')) {
    return {
      kind: 'transient',
      shouldClearOAuthToken: false,
      retryNextModel: true,
      message: 'Hệ thống Gemini AI đang quá tải tạm thời. Vui lòng thử lại sau vài giây.',
    };
  }

  return {
    kind: 'other',
    shouldClearOAuthToken: false,
    retryNextModel: false,
    message: rawMessage || `Lỗi gọi Gemini AI (HTTP ${status}).`,
  };
}
