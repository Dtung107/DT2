import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_LIMITS,
  deriveLessonTitle,
  formatFirebaseAuthError,
  generateSafeDocId,
  isValidFirestoreId,
  makeDeterministicProjectId,
  normalizePythonFileName,
  sanitizeWorkspaceSettingsInput,
  validateLessonInput,
  validateNoteInput,
  validatePythonProjectInput,
} from './cloudValidation';

test('isValidFirestoreId enforces strict alphanumeric/dash/underscore IDs within 128 chars', () => {
  assert.equal(isValidFirestoreId('user_123-abc'), true);
  assert.equal(isValidFirestoreId('a'.repeat(128)), true);
  assert.equal(isValidFirestoreId(''), false);
  assert.equal(isValidFirestoreId('a'.repeat(129)), false);
  assert.equal(isValidFirestoreId('bad/id'), false);
  assert.equal(isValidFirestoreId('bad.id'), false);
  assert.equal(isValidFirestoreId('bad id'), false);
});

test('generateSafeDocId generates valid Firestore IDs with clean prefix', () => {
  const id = generateSafeDocId('lesson!!');
  assert.equal(isValidFirestoreId(id), true);
  assert.equal(id.startsWith('lesson_'), true);
});

test('normalizePythonFileName appends .py, sanitizes slashes, and enforces bounds', () => {
  assert.equal(normalizePythonFileName(''), 'untitled.py');
  assert.equal(normalizePythonFileName('main'), 'main.py');
  assert.equal(normalizePythonFileName('MAIN.PY'), 'MAIN.PY');
  assert.equal(normalizePythonFileName('dir/sub\\test'), 'dir_sub_test.py');
  assert.equal(normalizePythonFileName('a'), 'a.py');
  assert.equal(normalizePythonFileName(''), 'untitled.py');
  const longName = normalizePythonFileName('x'.repeat(150));
  assert.equal(longName.endsWith('.py'), true);
  assert.equal(longName.length <= CLOUD_LIMITS.PROJECT_NAME_MAX, true);
});

test('makeDeterministicProjectId produces deterministic valid Firestore IDs', () => {
  const id1 = makeDeterministicProjectId('hello world');
  const id2 = makeDeterministicProjectId('hello world.py');
  const id3 = makeDeterministicProjectId('other.py');
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.equal(isValidFirestoreId(id1), true);
});

test('validatePythonProjectInput validates owner, filename, content size, and lineCount', () => {
  const badOwner = validatePythonProjectInput({
    ownerId: 'invalid/uid',
    name: 'test.py',
    content: 'print(1)',
  });
  assert.equal(badOwner.ok, false);

  const tooLarge = validatePythonProjectInput({
    ownerId: 'uid_123',
    name: 'big.py',
    content: 'a'.repeat(CLOUD_LIMITS.PROJECT_CONTENT_MAX + 1),
  });
  assert.equal(tooLarge.ok, false);

  const valid = validatePythonProjectInput({
    ownerId: 'uid_123',
    name: 'demo',
    content: 'a = 1\nb = 2\nprint(a + b)',
    description: '  Demo script  ',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.name, 'demo.py');
    assert.equal(valid.data.lineCount, 3);
    assert.equal(valid.data.description, 'Demo script');
  }
});

test('validateLessonInput rejects blank title/content and normalizes valid lessons', () => {
  const missingTitle = validateLessonInput({
    ownerId: 'uid_1',
    title: '   ',
    source: 'explain',
    content: 'Body',
  });
  assert.equal(missingTitle.ok, false);

  const missingContent = validateLessonInput({
    ownerId: 'uid_1',
    title: 'Title',
    source: 'explain',
    content: '   ',
  });
  assert.equal(missingContent.ok, false);

  const valid = validateLessonInput({
    ownerId: 'uid_1',
    title: '  Vòng lặp for  ',
    topic: 'loop.py',
    source: 'chat',
    codeSnippet: 'for i in range(5): print(i)',
    content: 'Giải thích vòng lặp for trong Python',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.title, 'Vòng lặp for');
    assert.equal(valid.data.source, 'chat');
  }
});

test('validateNoteInput validates title, color fallback, and length limits', () => {
  const bad = validateNoteInput({
    ownerId: 'uid_1',
    title: '  ',
    content: 'abc',
    color: 'amber',
  });
  assert.equal(bad.ok, false);

  const valid = validateNoteInput({
    ownerId: 'uid_1',
    title: 'Ghi chú thuật toán',
    content: 'Dùng dict để tra cứu O(1)',
    color: 'emerald',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.color, 'emerald');
  }
});

test('sanitizeWorkspaceSettingsInput clamps font sizes and enforces keySize/engine enums', () => {
  const sanitized = sanitizeWorkspaceSettingsInput({
    ownerId: 'uid_1',
    fontSize: 99,
    terminalFontSize: 2,
    keySize: 'invalid' as any,
    engine: 'unknown' as any,
    shortcuts: Array.from({ length: 120 }, (_, idx) => ({
      id: `k_${idx}`,
      label: `L${idx}`,
      insertText: 'x',
      category: 'char',
      visible: true,
    })),
  });

  assert.equal(sanitized.fontSize, 32);
  assert.equal(sanitized.terminalFontSize, 10);
  assert.equal(sanitized.keySize, 'large');
  assert.equal(sanitized.engine, 'pyodide');
  assert.equal(sanitized.shortcuts?.length, CLOUD_LIMITS.SHORTCUTS_MAX);
});

test('deriveLessonTitle extracts heading, falls back to topic or def name', () => {
  assert.equal(
    deriveLessonTitle('', '## Giải thích thuật toán QuickSort\nChi tiết...'),
    'Giải thích thuật toán QuickSort'
  );
  assert.equal(deriveLessonTitle('', 'ngắn', 'baitap.py'), 'Bài giảng: baitap.py');
  assert.equal(deriveLessonTitle('def tinh_tong(a, b):\n  return a+b', 'ok'), 'Giải thích hàm tinh_tong()');
});

test('formatFirebaseAuthError maps known auth error codes to Vietnamese messages', () => {
  assert.match(formatFirebaseAuthError({ code: 'auth/invalid-credential' }), /Email hoặc mật khẩu/);
  assert.match(formatFirebaseAuthError({ code: 'auth/operation-not-allowed' }), /Email\/Mật khẩu/);
  assert.match(formatFirebaseAuthError(new Error('Custom error')), /Custom error/);
});
