import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECT_GEMINI_MODELS,
  GEMINI_OAUTH_SCOPES,
  buildDirectChatSystemInstruction,
  buildDirectDebugPrompt,
  buildDirectGeminiGenerateUrl,
  buildDirectGeminiHeaders,
  classifyDirectGeminiError,
  extractTextFromGeminiPayload,
  normalizeDirectChatContents,
  parseTaggedDebugOutput,
  selectGeminiAuthStrategy,
} from './geminiDirect';

test('GEMINI_OAUTH_SCOPES uses least-privilege Gemini retriever scope', () => {
  assert.deepEqual(GEMINI_OAUTH_SCOPES, [
    'https://www.googleapis.com/auth/generative-language.retriever',
  ]);
});

test('selectGeminiAuthStrategy uses Google OAuth on APK and Web when signed in without custom API key', () => {
  const apkOAuth = selectGeminiAuthStrategy({
    savedApiKey: '',
    googleAccessToken: 'ya29.token',
    hasReachableBackend: false,
    isStandaloneApk: true,
    isGoogleSignedIn: true,
  });
  assert.deepEqual(apkOAuth, { mode: 'google_oauth', accessToken: 'ya29.token' });

  const webOAuth = selectGeminiAuthStrategy({
    savedApiKey: '',
    googleAccessToken: 'ya29.web',
    hasReachableBackend: true,
    isStandaloneApk: false,
    isGoogleSignedIn: true,
  });
  assert.deepEqual(webOAuth, { mode: 'google_oauth', accessToken: 'ya29.web' });
});

test('selectGeminiAuthStrategy uses direct_key on standalone APK when personal API key is saved', () => {
  const apkKey = selectGeminiAuthStrategy({
    savedApiKey: '  AIzaSyTestKey123  ',
    googleAccessToken: 'ya29.token',
    hasReachableBackend: false,
    isStandaloneApk: true,
    isGoogleSignedIn: true,
  });
  assert.deepEqual(apkKey, { mode: 'direct_key', apiKey: 'AIzaSyTestKey123' });

  const webKey = selectGeminiAuthStrategy({
    savedApiKey: 'AIzaSyTestKey123',
    googleAccessToken: null,
    hasReachableBackend: true,
    isStandaloneApk: false,
    isGoogleSignedIn: false,
  });
  assert.deepEqual(webKey, { mode: 'server_proxy', apiKey: 'AIzaSyTestKey123' });
});

test('selectGeminiAuthStrategy distinguishes Google signed-in reauth vs completely signed-out on standalone APK', () => {
  const reauth = selectGeminiAuthStrategy({
    savedApiKey: '',
    googleAccessToken: null,
    hasReachableBackend: false,
    isStandaloneApk: true,
    isGoogleSignedIn: true,
  });
  assert.deepEqual(reauth, { mode: 'missing_auth', reason: 'google_needs_reauth' });

  const missing = selectGeminiAuthStrategy({
    savedApiKey: '',
    googleAccessToken: null,
    hasReachableBackend: false,
    isStandaloneApk: true,
    isGoogleSignedIn: false,
  });
  assert.deepEqual(missing, { mode: 'missing_auth', reason: 'needs_signin_or_key' });
});

test('buildDirectGeminiHeaders and URL helpers format OAuth Bearer vs API key correctly', () => {
  assert.deepEqual(buildDirectGeminiHeaders({ type: 'oauth', token: 'ya29.abc' }), {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ya29.abc',
  });
  assert.deepEqual(buildDirectGeminiHeaders({ type: 'apiKey', token: 'AIza123' }), {
    'Content-Type': 'application/json',
    'x-goog-api-key': 'AIza123',
  });

  assert.equal(
    buildDirectGeminiGenerateUrl(DIRECT_GEMINI_MODELS[0], true),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse'
  );
  assert.equal(
    buildDirectGeminiGenerateUrl('gemini-2.5-flash-lite', false),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent'
  );
});

test('normalizeDirectChatContents merges consecutive roles and drops leading assistant greeting', () => {
  const result = normalizeDirectChatContents([
    { role: 'assistant', content: 'Chào bạn!' },
    { role: 'user', content: 'Hỏi 1' },
    { role: 'user', content: 'Hỏi 2' },
    { role: 'assistant', content: 'Trả lời 1' },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].role, 'user');
  assert.equal(result[0].parts[0].text, 'Hỏi 1\n\nHỏi 2');
  assert.equal(result[1].role, 'model');
  assert.equal(result[1].parts[0].text, 'Trả lời 1');
});

test('extractTextFromGeminiPayload extracts text across candidate parts cleanly', () => {
  const text = extractTextFromGeminiPayload({
    candidates: [
      {
        content: {
          parts: [{ text: 'Xin chào ' }, { text: 'Python!' }],
        },
      },
    ],
  });
  assert.equal(text, 'Xin chào Python!');
  assert.equal(extractTextFromGeminiPayload({}), '');
});

test('parseTaggedDebugOutput parses tagged stream sections and strips markdown fences', () => {
  const raw = `<<<ERRORTYPE>>>
SyntaxError
<<<LINENUMBER>>>
Dòng 12
<<<SUMMARY>>>
Thiếu dấu hai chấm sau câu lệnh for.
<<<EXPLANATION>>>
Trong Python cần có dấu : cuối vòng lặp for.
<<<FIXEDCODE>>>
\`\`\`python
for i in range(3):
    print(i)
\`\`\`
<<<SUGGESTIONS>>>
- Dùng dấu : sau vòng lặp
- Thụt lề 4 khoảng trắng`;

  const parsed = parseTaggedDebugOutput(raw, 'fallback');
  assert.equal(parsed.errorType, 'SyntaxError');
  assert.equal(parsed.lineNumber, 12);
  assert.equal(parsed.summary, 'Thiếu dấu hai chấm sau câu lệnh for.');
  assert.equal(parsed.fixedCode, 'for i in range(3):\n    print(i)');
  assert.deepEqual(parsed.suggestions, [
    'Dùng dấu : sau vòng lặp',
    'Thụt lề 4 khoảng trắng',
  ]);
});

test('classifyDirectGeminiError marks expired/insufficient OAuth tokens for reauth and clears token', () => {
  const expired = classifyDirectGeminiError(
    401,
    JSON.stringify({ error: { message: 'Request had invalid authentication credentials.' } }),
    'oauth'
  );
  assert.equal(expired.kind, 'token_expired');
  assert.equal(expired.shouldClearOAuthToken, true);
  assert.match(expired.message, /GOOGLE_AI_REAUTH_REQUIRED/);

  const scopeErr = classifyDirectGeminiError(
    403,
    JSON.stringify({
      error: { message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED' },
    }),
    'oauth'
  );
  assert.equal(scopeErr.kind, 'insufficient_scope');
  assert.equal(scopeErr.shouldClearOAuthToken, true);

  const quotaErr = classifyDirectGeminiError(429, 'RESOURCE_EXHAUSTED', 'oauth');
  assert.equal(quotaErr.kind, 'quota');
  assert.equal(quotaErr.retryNextModel, true);
  assert.equal(quotaErr.shouldClearOAuthToken, false);
});

test('prompt builders include code and context clearly', () => {
  const sys = buildDirectChatSystemInstruction('print(42)');
  assert.match(sys, /print\(42\)/);
  const dbg = buildDirectDebugPrompt('x =', 'SyntaxError', 'unit test');
  assert.match(dbg, /<<<ERRORTYPE>>>/);
  assert.match(dbg, /unit test/);
});
