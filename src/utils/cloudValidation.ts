import { ShortcutKey, KeySize } from '../types/shortcuts';
import { SyntaxTheme, TerminalTheme } from '../types/theme';
import { EngineType } from '../types';

export type LessonSource = 'explain' | 'chat' | 'debug' | 'lesson' | 'manual';
export type NoteColor = 'amber' | 'sky' | 'emerald' | 'rose' | 'slate';

export const CLOUD_LIMITS = {
  ID_MAX: 128,
  EMAIL_MAX: 320,
  DISPLAY_NAME_MAX: 120,
  PHOTO_URL_MAX: 1024,
  PROJECT_NAME_MIN: 4,
  PROJECT_NAME_MAX: 120,
  PROJECT_CONTENT_MAX: 400000,
  PROJECT_DESC_MAX: 500,
  PROJECT_LINES_MAX: 100000,
  LESSON_TITLE_MAX: 200,
  LESSON_TOPIC_MAX: 120,
  LESSON_SNIPPET_MAX: 50000,
  LESSON_CONTENT_MAX: 100000,
  NOTE_TITLE_MAX: 160,
  NOTE_CONTENT_MAX: 50000,
  SHORTCUTS_MAX: 100,
} as const;

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;
const PY_FILENAME_PATTERN = /^[^/\\]{1,116}\.py$/;

export function isValidFirestoreId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= CLOUD_LIMITS.ID_MAX &&
    ID_PATTERN.test(id)
  );
}

export function generateSafeDocId(prefix = 'doc'): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'doc';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${cleanPrefix}_${rand}`;
}

export function normalizePythonFileName(raw: string): string {
  const cleaned = (raw || '')
    .replace(/[/\\]/g, '_')
    .trim();

  if (!cleaned) return 'untitled.py';

  const withExt = cleaned.toLowerCase().endsWith('.py')
    ? cleaned
    : `${cleaned}.py`;

  if (withExt.length <= CLOUD_LIMITS.PROJECT_NAME_MAX) {
    return withExt.length >= CLOUD_LIMITS.PROJECT_NAME_MIN ? withExt : 'untitled.py';
  }

  const base = withExt.slice(0, -3).slice(0, CLOUD_LIMITS.PROJECT_NAME_MAX - 3);
  return `${base || 'script'}.py`;
}

export function makeDeterministicProjectId(fileName: string): string {
  const normalized = normalizePythonFileName(fileName);
  const slug = normalized
    .replace(/\.py$/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'script';

  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `py_${slug}_${hex}`;
}

export function validatePythonProjectInput(input: {
  ownerId: string;
  name: string;
  content: string;
  description?: string;
}): {
  ok: true;
  data: {
    ownerId: string;
    name: string;
    content: string;
    description?: string;
    lineCount: number;
  };
} | { ok: false; error: string } {
  if (!isValidFirestoreId(input.ownerId)) {
    return { ok: false, error: 'UID người dùng không hợp lệ.' };
  }

  const name = normalizePythonFileName(input.name);
  if (!PY_FILENAME_PATTERN.test(name)) {
    return { ok: false, error: 'Tên tệp Python phải kết thúc bằng .py và không chứa dấu / hoặc \\.' };
  }

  const content = typeof input.content === 'string' ? input.content : '';
  if (content.length > CLOUD_LIMITS.PROJECT_CONTENT_MAX) {
    return {
      ok: false,
      error: `Mã nguồn quá lớn (${content.length.toLocaleString()} ký tự, tối đa ${CLOUD_LIMITS.PROJECT_CONTENT_MAX.toLocaleString()}).`,
    };
  }

  const description =
    typeof input.description === 'string' && input.description.trim()
      ? input.description.trim().slice(0, CLOUD_LIMITS.PROJECT_DESC_MAX)
      : undefined;

  const lineCount = Math.min(
    CLOUD_LIMITS.PROJECT_LINES_MAX,
    Math.max(1, content.split('\n').length)
  );

  return {
    ok: true,
    data: {
      ownerId: input.ownerId,
      name,
      content,
      ...(description ? { description } : {}),
      lineCount,
    },
  };
}

const VALID_LESSON_SOURCES: readonly LessonSource[] = [
  'explain',
  'chat',
  'debug',
  'lesson',
  'manual',
];

export function validateLessonInput(input: {
  ownerId: string;
  title: string;
  topic?: string;
  source: LessonSource;
  codeSnippet?: string;
  content: string;
}): {
  ok: true;
  data: {
    ownerId: string;
    title: string;
    topic?: string;
    source: LessonSource;
    codeSnippet?: string;
    content: string;
  };
} | { ok: false; error: string } {
  if (!isValidFirestoreId(input.ownerId)) {
    return { ok: false, error: 'UID người dùng không hợp lệ.' };
  }

  const title = (input.title || '').trim().slice(0, CLOUD_LIMITS.LESSON_TITLE_MAX);
  if (!title) {
    return { ok: false, error: 'Tiêu đề bài giảng không được để trống.' };
  }

  const content = (input.content || '').trim().slice(0, CLOUD_LIMITS.LESSON_CONTENT_MAX);
  if (!content) {
    return { ok: false, error: 'Nội dung bài giảng không được để trống.' };
  }

  const source: LessonSource = VALID_LESSON_SOURCES.includes(input.source)
    ? input.source
    : 'explain';

  const topic =
    typeof input.topic === 'string' && input.topic.trim()
      ? input.topic.trim().slice(0, CLOUD_LIMITS.LESSON_TOPIC_MAX)
      : undefined;

  const codeSnippet =
    typeof input.codeSnippet === 'string' && input.codeSnippet.trim()
      ? input.codeSnippet.slice(0, CLOUD_LIMITS.LESSON_SNIPPET_MAX)
      : undefined;

  return {
    ok: true,
    data: {
      ownerId: input.ownerId,
      title,
      ...(topic ? { topic } : {}),
      source,
      ...(codeSnippet ? { codeSnippet } : {}),
      content,
    },
  };
}

const VALID_NOTE_COLORS: readonly NoteColor[] = ['amber', 'sky', 'emerald', 'rose', 'slate'];

export function validateNoteInput(input: {
  ownerId: string;
  title: string;
  content: string;
  color: NoteColor;
}): {
  ok: true;
  data: {
    ownerId: string;
    title: string;
    content: string;
    color: NoteColor;
  };
} | { ok: false; error: string } {
  if (!isValidFirestoreId(input.ownerId)) {
    return { ok: false, error: 'UID người dùng không hợp lệ.' };
  }

  const title = (input.title || '').trim().slice(0, CLOUD_LIMITS.NOTE_TITLE_MAX);
  if (!title) {
    return { ok: false, error: 'Vui lòng nhập tiêu đề ghi chú.' };
  }

  const content = (input.content || '').slice(0, CLOUD_LIMITS.NOTE_CONTENT_MAX);
  const color: NoteColor = VALID_NOTE_COLORS.includes(input.color) ? input.color : 'amber';

  return {
    ok: true,
    data: {
      ownerId: input.ownerId,
      title,
      content,
      color,
    },
  };
}

export function sanitizeWorkspaceSettingsInput(input: {
  ownerId: string;
  fontSize: number;
  terminalFontSize?: number;
  keySize: KeySize;
  engine: EngineType;
  syntaxTheme?: SyntaxTheme;
  terminalTheme?: TerminalTheme;
  shortcuts?: ShortcutKey[];
}) {
  const safeFontSize = Math.min(32, Math.max(10, Math.round(Number(input.fontSize) || 14)));
  const safeTerminalFontSize = Math.min(
    32,
    Math.max(10, Math.round(Number(input.terminalFontSize) || 13))
  );
  const safeKeySize: KeySize =
    input.keySize === 'small' || input.keySize === 'medium' || input.keySize === 'large'
      ? input.keySize
      : 'large';
  const safeEngine: EngineType = input.engine === 'cpython' ? 'cpython' : 'pyodide';

  const safeShortcuts = Array.isArray(input.shortcuts)
    ? input.shortcuts.slice(0, CLOUD_LIMITS.SHORTCUTS_MAX).map((s) => ({
        id: String(s.id || '').slice(0, 64),
        label: String(s.label || '').slice(0, 32),
        insertText: String(s.insertText || '').slice(0, 128),
        ...(typeof s.cursorOffset === 'number' ? { cursorOffset: s.cursorOffset } : {}),
        category: s.category || 'custom',
        ...(typeof s.description === 'string'
          ? { description: s.description.slice(0, 160) }
          : {}),
        visible: Boolean(s.visible),
        ...(typeof s.isHighlight === 'boolean' ? { isHighlight: s.isHighlight } : {}),
      }))
    : undefined;

  return {
    ownerId: input.ownerId,
    fontSize: safeFontSize,
    terminalFontSize: safeTerminalFontSize,
    keySize: safeKeySize,
    engine: safeEngine,
    ...(input.syntaxTheme ? { syntaxTheme: { ...input.syntaxTheme } } : {}),
    ...(input.terminalTheme ? { terminalTheme: { ...input.terminalTheme } } : {}),
    ...(safeShortcuts ? { shortcuts: safeShortcuts } : {}),
  };
}

export function deriveLessonTitle(
  code: string,
  content: string,
  topic?: string
): string {
  const firstHeading = content
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim())
    .find((l) => l.length >= 6);

  if (firstHeading) {
    return firstHeading.slice(0, 120);
  }
  if (topic && topic.trim()) {
    return `Bài giảng: ${topic.trim()}`.slice(0, 120);
  }
  const firstDef = code.match(/def\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
  if (firstDef?.[1]) {
    return `Giải thích hàm ${firstDef[1]}()`.slice(0, 120);
  }
  return 'Bài giảng Python AI';
}

export function formatFirebaseAuthError(err: unknown): string {
  const code = typeof (err as any)?.code === 'string' ? (err as any).code : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  switch (code) {
    case 'auth/invalid-email':
      return 'Địa chỉ Email không đúng định dạng.';
    case 'auth/user-disabled':
      return 'Tài khoản này đã bị tạm khóa.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Email hoặc mật khẩu không chính xác.';
    case 'auth/email-already-in-use':
      return 'Email này đã được đăng ký. Hãy chuyển sang tab Đăng nhập.';
    case 'auth/weak-password':
      return 'Mật khẩu quá yếu (cần tối thiểu 6 ký tự).';
    case 'auth/too-many-requests':
      return 'Quá nhiều lần thử liên tiếp. Vui lòng đợi ít phút rồi thử lại.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Bạn đã đóng cửa sổ đăng nhập Google trước khi hoàn tất.';
    case 'auth/popup-blocked':
      return 'Trình duyệt đang chặn cửa sổ bật lên (popup). Đang chuyển sang đăng nhập toàn trang...';
    case 'auth/operation-not-allowed':
      return 'Phương thức đăng nhập Email/Mật khẩu chưa được bật trong Firebase Console (Authentication -> Sign-in method).';
    case 'auth/unauthorized-domain':
      return 'Tên miền hiện tại chưa được thêm vào Authorized Domains trong Firebase Authentication.';
    case 'auth/network-request-failed':
      return 'Lỗi kết nối mạng khi liên hệ máy chủ xác thực Firebase.';
    case 'apk/developer-error':
      return msg || 'Ứng dụng Android (org.pydroid3.web) chưa khớp mã SHA-1 trên Firebase / Google Cloud Console.';
    default:
      return msg || 'Xác thực Firebase không thành công. Vui lòng thử lại.';
  }
}
