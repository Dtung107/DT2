import React, { useState, useEffect, useCallback } from 'react';
import { User } from 'firebase/auth';
import {
  X,
  Cloud,
  CloudUpload,
  CloudDownload,
  FileCode2,
  StickyNote,
  BookOpen,
  Settings,
  LogOut,
  RefreshCw,
  Trash2,
  Plus,
  Search,
  CheckCircle2,
  AlertCircle,
  Key,
  Smartphone,
  Server,
  Edit3,
  Copy,
  Check,
  Sparkles,
  Mail,
  Lock,
  UserPlus,
  LogIn,
  ShieldAlert,
  Code2,
} from 'lucide-react';
import { CodeFile, EngineType } from '../types';
import { SyntaxTheme, TerminalTheme } from '../types/theme';
import { ShortcutKey, KeySize } from '../types/shortcuts';
import {
  CloudLessonRecord,
  CloudNoteItem,
  CloudPythonProject,
  CloudWorkspaceSettings,
  deleteCloudLesson,
  deleteCloudNote,
  deleteCloudProject,
  ensureUserProfileDoc,
  firebaseSignOut,
  formatFirestoreUiError,
  getGoogleOAuthAccessToken,
  hasGoogleProviderSignedIn,
  hasPendingApkAuth,
  listCloudLessons,
  listCloudNotes,
  listCloudProjects,
  loadCloudWorkspaceSettings,
  pollPendingApkAuth,
  refreshFirebaseUser,
  registerWithEmailPassword,
  requestGoogleAiAuthorization,
  resendUserEmailVerification,
  saveCloudLesson,
  saveCloudNote,
  saveCloudProject,
  sendFirebasePasswordReset,
  setApkAuthEventListener,
  shouldUseApkBrowserAuth,
  signInWithEmailPassword,
  signInWithGoogleAccount,
  submitManualApkAuthCode,
  subscribeGoogleAiTokenStatus,
  syncAllTabsAndSettingsToCloud,
} from '../services/firebaseService';
import { getSavedGeminiApiKey } from '../services/geminiService';
import {
  NoteColor,
  formatFirebaseAuthError,
} from '../utils/cloudValidation';
import {
  clearCustomServerUrl,
  getApiBaseUrl,
  getCustomServerUrl,
  isMobileOrApk,
  saveCustomServerUrl,
  testBackendServerUrl,
} from '../utils/apiConfig';

interface FirebaseCloudModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  initialTab?: 'projects' | 'lessons' | 'notes' | 'settings';
  files: CodeFile[];
  activeFile: CodeFile | undefined;
  engine: EngineType;
  syntaxTheme: SyntaxTheme;
  terminalTheme: TerminalTheme;
  shortcuts: ShortcutKey[];
  keySize: KeySize;
  fontSize: number;
  terminalFontSize: number;
  aiStatus: 'online' | 'offline' | 'checking';
  aiStatusTooltip: string;
  onOpenProjectFromCloud: (fileName: string, content: string) => void;
  onApplySyncedSettings: (settings: CloudWorkspaceSettings) => void;
  onInsertSnippetToEditor: (snippet: string) => void;
  onOpenApiKeySettings: () => void;
  onOpenAIAssistant: (tab?: 'chat' | 'debug' | 'explain') => void;
  onOpenApkModal: () => void;
  onCheckAiStatus: () => void;
  onServerUrlChanged: () => void;
}

const NOTE_COLORS: {
  id: NoteColor;
  label: string;
  cardClass: string;
  dotClass: string;
}[] = [
  {
    id: 'amber',
    label: 'Vàng',
    cardClass: 'bg-amber-950/30 border-amber-500/40',
    dotClass: 'bg-amber-400',
  },
  {
    id: 'sky',
    label: 'Xanh dương',
    cardClass: 'bg-sky-950/30 border-sky-500/40',
    dotClass: 'bg-sky-400',
  },
  {
    id: 'emerald',
    label: 'Xanh lá',
    cardClass: 'bg-emerald-950/30 border-emerald-500/40',
    dotClass: 'bg-emerald-400',
  },
  {
    id: 'rose',
    label: 'Hồng',
    cardClass: 'bg-rose-950/30 border-rose-500/40',
    dotClass: 'bg-rose-400',
  },
  {
    id: 'slate',
    label: 'Xám',
    cardClass: 'bg-slate-800/40 border-slate-600/50',
    dotClass: 'bg-slate-400',
  },
];

function formatDateTime(ms: number): string {
  if (!ms) return 'Vừa xong';
  try {
    return new Date(ms).toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const FirebaseCloudModal: React.FC<FirebaseCloudModalProps> = ({
  isOpen,
  onClose,
  user,
  initialTab = 'projects',
  files,
  activeFile,
  engine,
  syntaxTheme,
  terminalTheme,
  shortcuts,
  keySize,
  fontSize,
  terminalFontSize,
  aiStatus,
  aiStatusTooltip,
  onOpenProjectFromCloud,
  onApplySyncedSettings,
  onInsertSnippetToEditor,
  onOpenApiKeySettings,
  onOpenAIAssistant,
  onOpenApkModal,
  onCheckAiStatus,
  onServerUrlChanged,
}) => {
  const [activeTab, setActiveTab] = useState<'projects' | 'lessons' | 'notes' | 'settings'>(
    initialTab
  );

  // Auth form states
  const [authMethod, setAuthMethod] = useState<'login' | 'register' | 'reset'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  // Status / busy
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // APK browser auth fallback states
  const [awaitingApkReturn, setAwaitingApkReturn] = useState(false);
  const [manualApkCode, setManualApkCode] = useState('');

  // Cloud Projects state
  const [projects, setProjects] = useState<CloudPythonProject[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');

  // Lesson History state
  const [lessons, setLessons] = useState<CloudLessonRecord[]>([]);
  const [loadingLessons, setLoadingLessons] = useState(false);
  const [lessonSearch, setLessonSearch] = useState('');
  const [expandedLessonId, setExpandedLessonId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showNewLessonForm, setShowNewLessonForm] = useState(false);
  const [newLessonTitle, setNewLessonTitle] = useState('');
  const [newLessonTopic, setNewLessonTopic] = useState('');
  const [newLessonContent, setNewLessonContent] = useState('');

  // Notes state
  const [notes, setNotes] = useState<CloudNoteItem[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteColor, setNoteColor] = useState<NoteColor>('amber');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  // Confirm Dialog (non-blocking)
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    isDanger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Server URL config state
  const [serverInput, setServerInput] = useState(() => getCustomServerUrl());
  const [testingServer, setTestingServer] = useState(false);
  const [hasGoogleAiToken, setHasGoogleAiToken] = useState<boolean>(() =>
    Boolean(getGoogleOAuthAccessToken())
  );

  const isSignedInAndVerified = Boolean(user && user.emailVerified);
  const isGoogleUser = hasGoogleProviderSignedIn(user);
  const isApkEnv = shouldUseApkBrowserAuth();
  const savedGeminiKey = getSavedGeminiApiKey();

  useEffect(() => {
    setHasGoogleAiToken(Boolean(getGoogleOAuthAccessToken()));
    return subscribeGoogleAiTokenStatus(() => {
      setHasGoogleAiToken(Boolean(getGoogleOAuthAccessToken()));
    });
  }, []);

  const loadAllCloudData = useCallback(async () => {
    if (!user || !user.emailVerified) return;
    setLoadingProjects(true);
    setLoadingLessons(true);
    setLoadingNotes(true);
    try {
      await ensureUserProfileDoc(user);
      const [projList, lessonList, noteList] = await Promise.all([
        listCloudProjects(60),
        listCloudLessons(50),
        listCloudNotes(50),
      ]);
      setProjects(projList);
      setLessons(lessonList);
      setNotes(noteList);
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirestoreUiError(err, 'Không thể tải dữ liệu từ Cloud Firestore.'),
      });
    } finally {
      setLoadingProjects(false);
      setLoadingLessons(false);
      setLoadingNotes(false);
    }
  }, [user]);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setServerInput(getCustomServerUrl());
    setAwaitingApkReturn(hasPendingApkAuth());
    if (isSignedInAndVerified) {
      void loadAllCloudData();
    } else {
      setProjects([]);
      setLessons([]);
      setNotes([]);
    }
  }, [isOpen, initialTab, isSignedInAndVerified, loadAllCloudData]);

  // Listen for APK browser auth completion while modal is open
  useEffect(() => {
    if (!isOpen) return;
    setApkAuthEventListener((evt) => {
      setAwaitingApkReturn(false);
      setStatusNotice({ type: evt.type, text: evt.message });
    });
    return () => {
      setApkAuthEventListener(undefined);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !awaitingApkReturn) return;
    const timer = window.setInterval(() => {
      pollPendingApkAuth()
        .then((res) => {
          if (res) {
            setAwaitingApkReturn(false);
            setManualApkCode('');
          }
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [isOpen, awaitingApkReturn]);

  if (!isOpen) return null;

  // ===========================================================================
  // Authentication Handlers
  // ===========================================================================
  const handleGoogleSignIn = async (switchAccount = false) => {
    setAuthBusy(true);
    setStatusNotice(null);
    setBusyMessage('Đang kết nối đăng nhập Google qua Firebase Auth...');
    try {
      const signedUser = await signInWithGoogleAccount({
        switchAccount,
        onProgress: (msg) => setBusyMessage(msg),
      });
      onCheckAiStatus();
      if (signedUser) {
        setAwaitingApkReturn(false);
        const tokenActive = Boolean(getGoogleOAuthAccessToken());
        setStatusNotice({
          type: 'success',
          text: tokenActive
            ? `Đã đăng nhập Google: ${signedUser.email || signedUser.displayName}. Gemini AI đã sẵn sàng!`
            : `Đã đăng nhập Google: ${signedUser.email || signedUser.displayName}. Bấm "Cấp quyền Gemini AI" nếu muốn dùng AI trực tiếp bằng tài khoản Google.`,
        });
      } else if (isApkEnv && hasPendingApkAuth()) {
        setAwaitingApkReturn(true);
        setStatusNotice({
          type: 'info',
          text: 'Trình duyệt đã mở. Hoàn tất đăng nhập Google để tự động quay lại ứng dụng.',
        });
      }
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirebaseAuthError(err),
      });
    } finally {
      setAuthBusy(false);
      setBusyMessage(null);
    }
  };

  const handleAuthorizeGoogleAi = async () => {
    setAuthBusy(true);
    setStatusNotice(null);
    setBusyMessage('Đang kích hoạt quyền gọi Gemini AI qua tài khoản Google...');
    try {
      const token = await requestGoogleAiAuthorization();
      onCheckAiStatus();
      if (token) {
        setStatusNotice({
          type: 'success',
          text: 'Đã kết nối Gemini AI thành công với tài khoản Google của bạn!',
        });
      } else {
        setStatusNotice({
          type: 'info',
          text: 'Chưa nhận được quyền OAuth Google AI. Bạn có thể thử lại hoặc nhập Khóa Gemini API cá nhân.',
        });
      }
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirebaseAuthError(err),
      });
    } finally {
      setAuthBusy(false);
      setBusyMessage(null);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = emailInput.trim();
    if (!cleanEmail) {
      setStatusNotice({ type: 'error', text: 'Vui lòng nhập địa chỉ Email.' });
      return;
    }

    setAuthBusy(true);
    setStatusNotice(null);

    try {
      if (authMethod === 'reset') {
        setBusyMessage('Đang gửi email đặt lại mật khẩu...');
        await sendFirebasePasswordReset(cleanEmail);
        setStatusNotice({
          type: 'success',
          text: `Đã gửi liên kết đặt lại mật khẩu tới ${cleanEmail}. Vui lòng kiểm tra hộp thư (kể cả mục Spam).`,
        });
        setAuthMethod('login');
      } else if (authMethod === 'register') {
        if (passwordInput.length < 6) {
          setStatusNotice({ type: 'error', text: 'Mật khẩu phải có ít nhất 6 ký tự.' });
          return;
        }
        setBusyMessage('Đang tạo tài khoản Firebase & gửi email xác thực...');
        const created = await registerWithEmailPassword(
          cleanEmail,
          passwordInput,
          displayNameInput
        );
        setPasswordInput('');
        setStatusNotice({
          type: 'info',
          text: `Đã tạo tài khoản ${created.email}! Vui lòng mở email bấm liên kết xác thực rồi nhấn "Tôi đã xác thực".`,
        });
      } else {
        if (!passwordInput) {
          setStatusNotice({ type: 'error', text: 'Vui lòng nhập mật khẩu.' });
          return;
        }
        setBusyMessage('Đang đăng nhập bằng Email...');
        const loggedIn = await signInWithEmailPassword(cleanEmail, passwordInput);
        setPasswordInput('');
        setStatusNotice({
          type: loggedIn.emailVerified ? 'success' : 'info',
          text: loggedIn.emailVerified
            ? `Đăng nhập thành công (${loggedIn.email})!`
            : `Đã đăng nhập ${loggedIn.email}. Hãy xác thực email để kích hoạt đồng bộ Cloud Firestore.`,
        });
      }
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirebaseAuthError(err),
      });
    } finally {
      setAuthBusy(false);
      setBusyMessage(null);
    }
  };

  const handleResendVerification = async () => {
    setAuthBusy(true);
    try {
      await resendUserEmailVerification();
      setStatusNotice({
        type: 'success',
        text: `Đã gửi lại email xác thực tới ${user?.email}. Vui lòng kiểm tra hộp thư.`,
      });
    } catch (err) {
      setStatusNotice({ type: 'error', text: formatFirebaseAuthError(err) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCheckVerified = async () => {
    setAuthBusy(true);
    try {
      const updated = await refreshFirebaseUser();
      if (updated?.emailVerified) {
        setStatusNotice({
          type: 'success',
          text: 'Email đã được xác thực! Cloud Firestore đã sẵn sàng.',
        });
        await loadAllCloudData();
      } else {
        setStatusNotice({
          type: 'info',
          text: 'Email vẫn chưa được xác thực. Hãy bấm liên kết trong hộp thư rồi kiểm tra lại.',
        });
      }
    } catch (err) {
      setStatusNotice({ type: 'error', text: formatFirebaseAuthError(err) });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSubmitManualCode = async () => {
    setAuthBusy(true);
    setBusyMessage('Đang xác thực mã APK...');
    try {
      const signed = await submitManualApkAuthCode(manualApkCode);
      if (signed) {
        setAwaitingApkReturn(false);
        setManualApkCode('');
      }
    } catch (err) {
      setStatusNotice({ type: 'error', text: formatFirebaseAuthError(err) });
    } finally {
      setAuthBusy(false);
      setBusyMessage(null);
    }
  };

  const handleLogout = async () => {
    await firebaseSignOut();
    setProjects([]);
    setLessons([]);
    setNotes([]);
    setStatusNotice({ type: 'info', text: 'Đã đăng xuất khỏi tài khoản Firebase.' });
  };

  // ===========================================================================
  // Cloud Projects Handlers
  // ===========================================================================
  const handleSaveActiveFileToCloud = async () => {
    if (!activeFile) return;
    if (!isSignedInAndVerified) {
      setStatusNotice({
        type: 'error',
        text: 'Vui lòng đăng nhập & xác thực tài khoản Firebase trước.',
      });
      return;
    }

    setBusyMessage(`Đang lưu "${activeFile.name}" lên Cloud Firestore...`);
    try {
      await saveCloudProject({
        name: activeFile.name,
        content: activeFile.content,
      });
      setStatusNotice({
        type: 'success',
        text: `Đã lưu tệp "${activeFile.name}" vào Cloud Firestore (UID: ${user?.uid.slice(0, 8)}...).`,
      });
      const updated = await listCloudProjects(60);
      setProjects(updated);
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirestoreUiError(err, 'Không thể lưu tệp lên Cloud Firestore.'),
      });
    } finally {
      setBusyMessage(null);
    }
  };

  const handleSyncAllToCloud = async () => {
    if (!isSignedInAndVerified) {
      setStatusNotice({
        type: 'error',
        text: 'Vui lòng đăng nhập & xác thực tài khoản Firebase trước.',
      });
      return;
    }

    const executeSync = async () => {
      setBusyMessage(`Đang đồng bộ ${files.length} tệp .py & cấu hình IDE lên Cloud Firestore...`);
      try {
        const res = await syncAllTabsAndSettingsToCloud({
          files,
          fontSize,
          terminalFontSize,
          keySize,
          engine,
          syntaxTheme,
          terminalTheme,
          shortcuts,
        });
        const updated = await listCloudProjects(60);
        setProjects(updated);
        setStatusNotice({
          type: 'success',
          text: `Đã đồng bộ ${res.syncedFilesCount} tệp Python & cấu hình IDE lên Cloud Firestore!`,
        });
      } catch (err) {
        setStatusNotice({
          type: 'error',
          text: formatFirestoreUiError(err, 'Đồng bộ lên Cloud Firestore thất bại.'),
        });
      } finally {
        setBusyMessage(null);
      }
    };

    if (projects.length > 0) {
      setConfirmAction({
        title: 'Đồng bộ tất cả tab & cài đặt lên Cloud?',
        message: `Sẽ đẩy ${files.length} tệp Python đang mở cùng cấu hình IDE lên Cloud Firestore của bạn.`,
        confirmLabel: 'Đồng bộ lên Cloud',
        onConfirm: executeSync,
      });
    } else {
      await executeSync();
    }
  };

  const handleRestoreSettingsFromCloud = async () => {
    if (!isSignedInAndVerified) return;
    setBusyMessage('Đang tải cài đặt IDE từ Cloud Firestore...');
    try {
      const settings = await loadCloudWorkspaceSettings();
      if (!settings) {
        setStatusNotice({
          type: 'info',
          text: 'Chưa có cài đặt IDE nào được đồng bộ trên Cloud.',
        });
        return;
      }
      setConfirmAction({
        title: 'Áp dụng cài đặt IDE từ Cloud?',
        message: 'Màu cú pháp, màu terminal, cỡ chữ và phím tắt sẽ được khôi phục từ Cloud Firestore.',
        confirmLabel: 'Khôi phục cài đặt',
        onConfirm: async () => {
          onApplySyncedSettings(settings);
          setStatusNotice({
            type: 'success',
            text: 'Đã khôi phục cài đặt IDE từ Cloud Firestore!',
          });
        },
      });
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirestoreUiError(err, 'Không thể tải cài đặt từ Cloud.'),
      });
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDeleteProject = (proj: CloudPythonProject) => {
    setConfirmAction({
      title: 'Xóa dự án Python khỏi Cloud?',
      message: `Bạn có chắc muốn xóa vĩnh viễn "${proj.name}" khỏi Cloud Firestore?`,
      confirmLabel: 'Xóa dự án',
      isDanger: true,
      onConfirm: async () => {
        setBusyMessage(`Đang xóa ${proj.name}...`);
        try {
          await deleteCloudProject(proj.id);
          setProjects((prev) => prev.filter((p) => p.id !== proj.id));
          setStatusNotice({ type: 'success', text: `Đã xóa "${proj.name}" khỏi Cloud Firestore.` });
        } catch (err) {
          setStatusNotice({
            type: 'error',
            text: formatFirestoreUiError(err, 'Không thể xóa dự án.'),
          });
        } finally {
          setBusyMessage(null);
        }
      },
    });
  };

  // ===========================================================================
  // Lesson History Handlers
  // ===========================================================================
  const handleCreateManualLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedInAndVerified) return;
    setBusyMessage('Đang lưu bài giảng lên Cloud Firestore...');
    try {
      const saved = await saveCloudLesson({
        title: newLessonTitle.trim(),
        topic: newLessonTopic.trim() || activeFile?.name,
        source: 'manual',
        codeSnippet: activeFile?.content || undefined,
        content: newLessonContent.trim(),
      });
      setLessons((prev) => [saved, ...prev]);
      setNewLessonTitle('');
      setNewLessonTopic('');
      setNewLessonContent('');
      setShowNewLessonForm(false);
      setStatusNotice({ type: 'success', text: 'Đã lưu bài giảng vào Cloud Firestore!' });
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: formatFirestoreUiError(err, 'Không thể lưu bài giảng.'),
      });
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDeleteLesson = (lesson: CloudLessonRecord) => {
    setConfirmAction({
      title: 'Xóa bài giảng khỏi lịch sử?',
      message: `Xác nhận xóa bài giảng "${lesson.title}" khỏi Cloud Firestore?`,
      confirmLabel: 'Xóa bài giảng',
      isDanger: true,
      onConfirm: async () => {
        setBusyMessage('Đang xóa bài giảng...');
        try {
          await deleteCloudLesson(lesson.id);
          setLessons((prev) => prev.filter((l) => l.id !== lesson.id));
          setStatusNotice({ type: 'success', text: `Đã xóa bài giảng "${lesson.title}".` });
        } catch (err) {
          setStatusNotice({
            type: 'error',
            text: formatFirestoreUiError(err, 'Không thể xóa bài giảng.'),
          });
        } finally {
          setBusyMessage(null);
        }
      },
    });
  };

  // ===========================================================================
  // Notes Handlers
  // ===========================================================================
  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedInAndVerified) return;
    if (!noteTitle.trim()) {
      setStatusNotice({ type: 'error', text: 'Vui lòng nhập tiêu đề ghi chú.' });
      return;
    }

    const runSave = async () => {
      setBusyMessage('Đang lưu ghi chú lên Cloud Firestore...');
      try {
        const saved = await saveCloudNote({
          noteId: editingNoteId || undefined,
          title: noteTitle.trim(),
          content: noteContent,
          color: noteColor,
        });
        setNotes((prev) => {
          const exists = prev.some((n) => n.id === saved.id);
          return exists
            ? prev.map((n) => (n.id === saved.id ? saved : n))
            : [saved, ...prev];
        });
        setNoteTitle('');
        setNoteContent('');
        setNoteColor('amber');
        setEditingNoteId(null);
        setStatusNotice({ type: 'success', text: 'Đã lưu ghi chú vào Cloud Firestore!' });
      } catch (err) {
        setStatusNotice({
          type: 'error',
          text: formatFirestoreUiError(err, 'Không thể lưu ghi chú.'),
        });
      } finally {
        setBusyMessage(null);
      }
    };

    if (editingNoteId) {
      setConfirmAction({
        title: 'Cập nhật ghi chú?',
        message: `Lưu thay đổi cho ghi chú "${noteTitle.trim()}" lên Cloud Firestore?`,
        confirmLabel: 'Cập nhật',
        onConfirm: runSave,
      });
    } else {
      await runSave();
    }
  };

  const handleDeleteNote = (note: CloudNoteItem) => {
    setConfirmAction({
      title: 'Xóa ghi chú khỏi Cloud?',
      message: `Bạn có chắc muốn xóa ghi chú "${note.title}"?`,
      confirmLabel: 'Xóa ghi chú',
      isDanger: true,
      onConfirm: async () => {
        setBusyMessage('Đang xóa ghi chú...');
        try {
          await deleteCloudNote(note.id);
          setNotes((prev) => prev.filter((n) => n.id !== note.id));
          if (editingNoteId === note.id) {
            setEditingNoteId(null);
            setNoteTitle('');
            setNoteContent('');
          }
          setStatusNotice({ type: 'success', text: 'Đã xóa ghi chú khỏi Cloud Firestore.' });
        } catch (err) {
          setStatusNotice({
            type: 'error',
            text: formatFirestoreUiError(err, 'Không thể xóa ghi chú.'),
          });
        } finally {
          setBusyMessage(null);
        }
      },
    });
  };

  // ===========================================================================
  // Server URL Helper (for APK AI / CPython Backend)
  // ===========================================================================
  const handleSaveServerUrl = async () => {
    const saved = saveCustomServerUrl(serverInput);
    if (saved.ok === false) {
      setStatusNotice({ type: 'error', text: saved.error });
      return;
    }
    setServerInput(saved.url);
    onServerUrlChanged();
    setTestingServer(true);
    try {
      const check = await testBackendServerUrl(saved.url, 30000);
      setStatusNotice({
        type: check.ok ? 'success' : 'error',
        text: check.message,
      });
    } finally {
      setTestingServer(false);
    }
  };

  const filteredProjects = projects.filter((p) => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return true;
    return p.name.toLowerCase().includes(q);
  });

  const filteredLessons = lessons.filter((l) => {
    const q = lessonSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      l.title.toLowerCase().includes(q) ||
      (l.topic || '').toLowerCase().includes(q) ||
      l.content.toLowerCase().includes(q)
    );
  });

  const copyText = (text: string, id: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
  };

  const sourceLabel = (source: CloudLessonRecord['source']) => {
    switch (source) {
      case 'explain':
        return 'Giải thích mã';
      case 'lesson':
        return 'Bài giảng AI';
      case 'debug':
        return 'Gỡ lỗi AI';
      case 'chat':
        return 'Trò chuyện AI';
      default:
        return 'Tự tạo';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[min(92vh,840px)] bg-[#141722] border border-cyan-500/35 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-100 relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#1a2030] border-b border-slate-700/80 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-gradient-to-br from-cyan-500 via-sky-600 to-indigo-600 text-white shadow-md shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-bold text-sm sm:text-base text-white truncate">
                Tài Khoản &amp; Lưu Trữ Firebase
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Dự án Python (.py), Lịch sử bài giảng &amp; Ghi chú theo UID
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition shrink-0"
            aria-label="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Auth Status / Portal Bar */}
        <div className="px-4 py-3 bg-[#10141f] border-b border-slate-800 shrink-0 space-y-2.5">
          {user ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center space-x-3 min-w-0">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Avatar'}
                      className="w-10 h-10 rounded-full border border-emerald-400/60 object-cover shrink-0"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-gradient-to-br from-cyan-600 to-indigo-600 flex items-center justify-center font-bold text-sm text-white shrink-0">
                      {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-bold text-white flex items-center gap-1.5 flex-wrap">
                      <span className="truncate">{user.displayName || 'Thành viên Pydroid 3'}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                          user.emailVerified
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                        }`}
                      >
                        {user.emailVerified ? 'Firestore Đã Kết Nối' : 'Chờ xác thực Email'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {user.email} • UID: <span className="font-mono text-cyan-300/80">{user.uid.slice(0, 10)}...</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isGoogleUser && (
                    hasGoogleAiToken ? (
                      <span className="px-2.5 py-1.5 rounded-lg bg-emerald-950/50 border border-emerald-500/40 text-emerald-300 text-xs flex items-center space-x-1 font-medium">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Google AI Sẵn sàng</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => void handleAuthorizeGoogleAi()}
                        disabled={authBusy}
                        className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold flex items-center space-x-1 transition disabled:opacity-60"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Cấp quyền Gemini AI</span>
                      </button>
                    )
                  )}
                  {isSignedInAndVerified && (
                    <button
                      onClick={() => void loadAllCloudData()}
                      disabled={loadingProjects || loadingLessons || loadingNotes}
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-500/40 text-cyan-200 text-xs flex items-center space-x-1 transition"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          loadingProjects || loadingLessons || loadingNotes ? 'animate-spin' : ''
                        }`}
                      />
                      <span>Tải lại Cloud</span>
                    </button>
                  )}
                  <button
                    onClick={handleLogout}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-900/50 border border-rose-500/40 text-rose-300 text-xs flex items-center space-x-1 transition"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Đăng xuất</span>
                  </button>
                </div>
              </div>

              {!user.emailVerified && (
                <div className="p-2.5 rounded-xl bg-amber-950/40 border border-amber-500/50 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-start space-x-2 flex-1 min-w-[200px]">
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      Vui lòng bấm liên kết xác thực đã gửi tới <strong>{user.email}</strong> để kích hoạt đồng bộ Cloud Firestore.
                    </span>
                  </div>
                  <div className="flex items-center space-x-1.5 shrink-0">
                    <button
                      onClick={handleResendVerification}
                      disabled={authBusy}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] font-semibold"
                    >
                      Gửi lại Email
                    </button>
                    <button
                      onClick={handleCheckVerified}
                      disabled={authBusy}
                      className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold"
                    >
                      Tôi đã xác thực
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Primary Google + Email Sign-In Portal */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Google Auth Card */}
                <div className="p-3 rounded-xl bg-[#161c2c] border border-slate-700/80 flex flex-col justify-between space-y-2.5">
                  <div>
                    <div className="text-xs font-bold text-slate-100">Đăng nhập nhanh bằng Google</div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Xác thực Firebase tức thì, tự động kích hoạt lưu trữ đám mây cho riêng tài khoản của bạn.
                    </p>
                  </div>
                  <button
                    onClick={() => void handleGoogleSignIn(false)}
                    disabled={authBusy}
                    className="w-full inline-flex items-center justify-center bg-white hover:bg-slate-100 active:bg-slate-200 text-[#1f1f1f] font-semibold text-xs px-4 py-2.5 rounded-xl border border-slate-300 shadow transition disabled:opacity-60"
                  >
                    <svg viewBox="0 0 48 48" className="w-4 h-4 mr-2 shrink-0">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>Đăng nhập bằng Google</span>
                  </button>
                </div>

                {/* Email & Password Auth Card */}
                <form
                  onSubmit={handleEmailAuthSubmit}
                  className="p-3 rounded-xl bg-[#161c2c] border border-cyan-500/30 space-y-2"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={() => setAuthMethod('login')}
                        className={`px-2 py-1 rounded-lg font-semibold transition ${
                          authMethod === 'login'
                            ? 'bg-cyan-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Đăng nhập Email
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuthMethod('register')}
                        className={`px-2 py-1 rounded-lg font-semibold transition ${
                          authMethod === 'register'
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Đăng ký
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAuthMethod(authMethod === 'reset' ? 'login' : 'reset')}
                      className="text-[10.5px] text-sky-400 hover:underline"
                    >
                      {authMethod === 'reset' ? 'Quay lại' : 'Quên mật khẩu?'}
                    </button>
                  </div>

                  {authMethod === 'register' && (
                    <input
                      type="text"
                      value={displayNameInput}
                      onChange={(e) => setDisplayNameInput(e.target.value)}
                      placeholder="Tên hiển thị (VD: Minh Anh)"
                      className="w-full bg-[#0b0f18] border border-slate-700 focus:border-cyan-400 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none"
                    />
                  )}

                  <div className="relative">
                    <Mail className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="Email của bạn..."
                      required
                      className="w-full bg-[#0b0f18] border border-slate-700 focus:border-cyan-400 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-slate-100 focus:outline-none"
                    />
                  </div>

                  {authMethod !== 'reset' && (
                    <div className="relative">
                      <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="password"
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder={authMethod === 'register' ? 'Mật khẩu (tối thiểu 6 ký tự)' : 'Mật khẩu'}
                        required
                        className="w-full bg-[#0b0f18] border border-slate-700 focus:border-cyan-400 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-slate-100 focus:outline-none"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full py-2 rounded-lg bg-gradient-to-r from-cyan-600 to-indigo-600 hover:brightness-110 text-white font-bold text-xs flex items-center justify-center space-x-1.5 transition disabled:opacity-60"
                  >
                    {authMethod === 'register' ? (
                      <UserPlus className="w-3.5 h-3.5" />
                    ) : (
                      <LogIn className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {authMethod === 'register'
                        ? 'Tạo tài khoản Email'
                        : authMethod === 'reset'
                        ? 'Gửi Email đặt lại mật khẩu'
                        : 'Đăng nhập bằng Email'}
                    </span>
                  </button>
                </form>
              </div>

              {awaitingApkReturn && (
                <div className="p-2.5 rounded-xl bg-sky-950/40 border border-sky-500/40 text-xs flex flex-wrap items-center gap-2">
                  <span className="text-sky-200 flex-1 min-w-[180px]">
                    Nếu trình duyệt không tự quay lại APK, nhập mã 8 ký tự:
                  </span>
                  <input
                    type="text"
                    value={manualApkCode}
                    onChange={(e) => setManualApkCode(e.target.value.toUpperCase())}
                    placeholder="VD: AB12-CD34"
                    className="w-32 bg-[#0b0f18] border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono text-amber-300"
                  />
                  <button
                    onClick={handleSubmitManualCode}
                    disabled={authBusy || !manualApkCode.trim()}
                    className="px-3 py-1 rounded-lg bg-emerald-600 text-white font-bold text-xs"
                  >
                    Xác nhận
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Status & Busy Banner */}
          {(busyMessage || statusNotice) && (
            <div
              className={`px-3 py-2 rounded-xl text-xs flex items-center space-x-2 border ${
                busyMessage
                  ? 'bg-sky-950/40 border-sky-600/40 text-sky-200'
                  : statusNotice?.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-600/40 text-emerald-200'
                  : statusNotice?.type === 'error'
                  ? 'bg-rose-950/40 border-rose-600/40 text-rose-200'
                  : 'bg-slate-800/70 border-slate-600/40 text-slate-200'
              }`}
            >
              {busyMessage ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0 text-sky-400" />
              ) : statusNotice?.type === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
              )}
              <span className="flex-1">{busyMessage || statusNotice?.text}</span>
              {!busyMessage && (
                <button
                  onClick={() => setStatusNotice(null)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center bg-[#10131d] px-2.5 sm:px-3 pt-2 border-b border-slate-800 text-[11px] sm:text-xs shrink-0 overflow-x-auto no-scrollbar">
          <button
            onClick={() => setActiveTab('projects')}
            className={`pb-2 px-2.5 sm:px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap transition ${
              activeTab === 'projects'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Dự án Python ({projects.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('lessons')}
            className={`pb-2 px-2.5 sm:px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap transition ${
              activeTab === 'lessons'
                ? 'border-indigo-400 text-indigo-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Lịch sử bài giảng ({lessons.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('notes')}
            className={`pb-2 px-2.5 sm:px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap transition ${
              activeTab === 'notes'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <StickyNote className="w-3.5 h-3.5" />
            <span>Ghi chú Cloud ({notes.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('settings')}
            className={`pb-2 px-2.5 sm:px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap transition ${
              activeTab === 'settings'
                ? 'border-emerald-400 text-emerald-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Gemini API &amp; APK</span>
          </button>
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* TAB 1: PYTHON PROJECTS */}
          {activeTab === 'projects' && (
            <>
              {!isSignedInAndVerified ? (
                <div className="p-6 rounded-2xl bg-[#191e2c] border border-slate-800 text-center space-y-3">
                  <Cloud className="w-10 h-10 text-cyan-400 mx-auto" />
                  <h3 className="font-bold text-sm text-white">
                    Lưu trữ &amp; đồng bộ dự án Python (.py) trên Cloud Firestore
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                    Đăng nhập bằng Google hoặc Email ở phía trên để lưu an toàn toàn bộ tệp Python, cài đặt giao diện và phím tắt riêng theo tài khoản của bạn.
                  </p>
                </div>
              ) : (
                <>
                  {/* Quick Cloud Sync Actions */}
                  <div className="p-3.5 rounded-xl bg-gradient-to-r from-[#162034] to-[#171d2c] border border-cyan-500/35 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold text-cyan-200">
                          Đồng bộ Workspace lên Cloud Firestore
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Lưu riêng theo UID cá nhân ({files.length} tệp đang mở trong trình soạn thảo).
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeFile && (
                          <button
                            onClick={handleSaveActiveFileToCloud}
                            disabled={!!busyMessage}
                            className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold flex items-center space-x-1.5 transition disabled:opacity-50"
                          >
                            <CloudUpload className="w-3.5 h-3.5" />
                            <span>Lưu &ldquo;{activeFile.name}&rdquo;</span>
                          </button>
                        )}
                        <button
                          onClick={handleSyncAllToCloud}
                          disabled={!!busyMessage}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center space-x-1.5 transition disabled:opacity-50"
                        >
                          <CloudUpload className="w-3.5 h-3.5" />
                          <span>Đồng bộ tất cả tab</span>
                        </button>
                        <button
                          onClick={handleRestoreSettingsFromCloud}
                          disabled={!!busyMessage}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-semibold flex items-center space-x-1.5 transition"
                        >
                          <CloudDownload className="w-3.5 h-3.5 text-sky-400" />
                          <span>Tải cài đặt IDE</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Saved Python Projects List */}
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={projectSearch}
                          onChange={(e) => setProjectSearch(e.target.value)}
                          placeholder="Tìm tệp .py trên Cloud Firestore..."
                          className="w-full bg-[#0e121b] border border-slate-700 focus:border-cyan-400 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#111520] border border-slate-800 divide-y divide-slate-800/80">
                      {loadingProjects ? (
                        <div className="p-6 text-center text-xs text-slate-400">
                          Đang tải danh sách dự án Python...
                        </div>
                      ) : filteredProjects.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-400">
                          Chưa có dự án Python nào trên Cloud. Nhấn &ldquo;Lưu {activeFile?.name || 'main.py'}&rdquo; ở trên để lưu ngay!
                        </div>
                      ) : (
                        filteredProjects.map((proj) => (
                          <div
                            key={proj.id}
                            className="p-3 flex items-center justify-between gap-3 hover:bg-slate-800/35 transition"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-mono font-bold text-cyan-200 truncate">
                                {proj.name}
                              </div>
                              <div className="text-[10.5px] text-slate-400 mt-0.5">
                                {proj.lineCount} dòng • Cập nhật: {formatDateTime(proj.updatedAtMs)}
                              </div>
                            </div>

                            <div className="flex items-center space-x-1.5 shrink-0">
                              <button
                                onClick={() => {
                                  onOpenProjectFromCloud(proj.name, proj.content);
                                  onClose();
                                }}
                                className="px-2.5 py-1 rounded-lg bg-cyan-600/25 hover:bg-cyan-600 text-cyan-200 hover:text-white border border-cyan-500/40 text-[11px] font-semibold transition"
                              >
                                Mở vào Editor
                              </button>
                              <button
                                onClick={() => handleDeleteProject(proj)}
                                className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 transition"
                                title="Xóa dự án khỏi Cloud"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* TAB 2: LESSON HISTORY */}
          {activeTab === 'lessons' && (
            <>
              {!isSignedInAndVerified ? (
                <div className="p-6 rounded-2xl bg-[#191e2c] border border-slate-800 text-center space-y-3">
                  <BookOpen className="w-10 h-10 text-indigo-400 mx-auto" />
                  <h3 className="font-bold text-sm text-white">
                    Lịch sử bài giảng Python cá nhân
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                    Đăng nhập bằng Google hoặc Email để lưu giữ toàn bộ bài giảng, giải thích code từ Gemini AI và xem lại bất cứ lúc nào.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={lessonSearch}
                        onChange={(e) => setLessonSearch(e.target.value)}
                        placeholder="Tìm kiếm trong lịch sử bài giảng..."
                        className="w-full bg-[#0e121b] border border-slate-700 focus:border-indigo-400 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center space-x-2">
                      <button
                        onClick={() => {
                          onClose();
                          onOpenAIAssistant('explain');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-sky-600 hover:brightness-110 text-white text-xs font-bold flex items-center space-x-1.5"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Tạo bài giảng bằng AI</span>
                      </button>

                      <button
                        onClick={() => setShowNewLessonForm((v) => !v)}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-semibold flex items-center space-x-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Thêm thủ công</span>
                      </button>
                    </div>
                  </div>

                  {showNewLessonForm && (
                    <form
                      onSubmit={handleCreateManualLesson}
                      className="p-3.5 rounded-xl bg-[#181d2c] border border-indigo-500/40 space-y-2.5"
                    >
                      <div className="text-xs font-bold text-indigo-300">
                        Lưu bài giảng mới vào Cloud Firestore
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newLessonTitle}
                          onChange={(e) => setNewLessonTitle(e.target.value)}
                          placeholder="Tiêu đề bài giảng..."
                          required
                          className="bg-[#0d1018] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-400"
                        />
                        <input
                          type="text"
                          value={newLessonTopic}
                          onChange={(e) => setNewLessonTopic(e.target.value)}
                          placeholder="Chủ đề / tên file (tùy chọn)"
                          className="bg-[#0d1018] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-400"
                        />
                      </div>
                      <textarea
                        rows={4}
                        value={newLessonContent}
                        onChange={(e) => setNewLessonContent(e.target.value)}
                        placeholder="Nội dung bài giảng hoặc tóm tắt kiến thức Python..."
                        required
                        className="w-full bg-[#0d1018] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-indigo-400"
                      />
                      <div className="flex justify-end space-x-2">
                        <button
                          type="button"
                          onClick={() => setShowNewLessonForm(false)}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs"
                        >
                          Hủy
                        </button>
                        <button
                          type="submit"
                          disabled={!!busyMessage}
                          className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs"
                        >
                          Lưu bài giảng
                        </button>
                      </div>
                    </form>
                  )}

                  {loadingLessons ? (
                    <div className="p-6 text-center text-xs text-slate-400">
                      Đang tải lịch sử bài giảng...
                    </div>
                  ) : filteredLessons.length === 0 ? (
                    <div className="p-6 rounded-xl bg-[#111520] border border-slate-800 text-center text-xs text-slate-400 space-y-2">
                      <p>Chưa có bài giảng nào được lưu trong lịch sử.</p>
                      <p className="text-[11px] text-slate-500">
                        Mở Trợ lý AI → Giải thích mã hoặc Trò chuyện AI rồi bấm &ldquo;Lưu bài giảng&rdquo; để lưu vào Cloud Firestore!
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {filteredLessons.map((lesson) => {
                        const isExpanded = expandedLessonId === lesson.id;
                        return (
                          <div
                            key={lesson.id}
                            className="p-3.5 rounded-xl bg-[#161b28] border border-indigo-500/30 space-y-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                onClick={() =>
                                  setExpandedLessonId(isExpanded ? null : lesson.id)
                                }
                                className="text-left flex-1 min-w-0"
                              >
                                <div className="flex items-center flex-wrap gap-1.5">
                                  <span className="text-xs sm:text-sm font-bold text-white truncate">
                                    {lesson.title}
                                  </span>
                                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                                    {sourceLabel(lesson.source)}
                                  </span>
                                  {lesson.topic && (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-cyan-300">
                                      {lesson.topic}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10.5px] text-slate-400 mt-0.5">
                                  Lưu lúc: {formatDateTime(lesson.updatedAtMs)}
                                </div>
                              </button>

                              <div className="flex items-center space-x-1 shrink-0">
                                <button
                                  onClick={() => copyText(lesson.content, lesson.id)}
                                  className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition"
                                  title="Sao chép nội dung bài giảng"
                                >
                                  {copiedId === lesson.id ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <button
                                  onClick={() => handleDeleteLesson(lesson)}
                                  className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 transition"
                                  title="Xóa bài giảng"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div
                              className={`text-xs text-slate-200 whitespace-pre-wrap leading-relaxed bg-[#0f131d] rounded-lg p-2.5 border border-slate-800/80 ${
                                isExpanded ? '' : 'line-clamp-4'
                              }`}
                            >
                              {lesson.content}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <button
                                onClick={() =>
                                  setExpandedLessonId(isExpanded ? null : lesson.id)
                                }
                                className="text-[11px] text-indigo-300 hover:underline font-medium"
                              >
                                {isExpanded ? 'Thu gọn nội dung' : 'Xem toàn bộ bài giảng'}
                              </button>

                              {lesson.codeSnippet && (
                                <button
                                  onClick={() => {
                                    onInsertSnippetToEditor(lesson.codeSnippet!);
                                    onClose();
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600/25 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-[11px] font-semibold flex items-center space-x-1 transition"
                                >
                                  <Code2 className="w-3.5 h-3.5" />
                                  <span>Chèn code mẫu vào Editor</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 3: CLOUD NOTES */}
          {activeTab === 'notes' && (
            <>
              {!isSignedInAndVerified ? (
                <div className="p-6 rounded-2xl bg-[#191e2c] border border-slate-800 text-center space-y-3">
                  <StickyNote className="w-10 h-10 text-amber-400 mx-auto" />
                  <h3 className="font-bold text-sm text-white">Ghi chú lập trình Cloud Firestore</h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                    Đăng nhập tài khoản Firebase để lưu ghi chú, đoạn mã Python hay dùng và đồng bộ giữa Web và Android.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <form
                    onSubmit={handleSaveNote}
                    className="p-3.5 rounded-xl bg-[#191e2c] border border-amber-500/35 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-300">
                        {editingNoteId ? 'Chỉnh sửa ghi chú' : 'Tạo ghi chú mới (Cloud Firestore)'}
                      </span>
                      <div className="flex items-center space-x-1.5">
                        {NOTE_COLORS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setNoteColor(c.id)}
                            title={c.label}
                            className={`w-4.5 h-4.5 rounded-full ${c.dotClass} ${
                              noteColor === c.id
                                ? 'ring-2 ring-white scale-110'
                                : 'opacity-60 hover:opacity-100'
                            } transition`}
                          />
                        ))}
                      </div>
                    </div>

                    <input
                      type="text"
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      placeholder="Tiêu đề ghi chú (VD: Công thức NumPy hay dùng)..."
                      className="w-full bg-[#0d1018] border border-slate-700 focus:border-amber-400 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none"
                    />
                    <textarea
                      rows={3}
                      value={noteContent}
                      onChange={(e) => setNoteContent(e.target.value)}
                      placeholder="Nội dung ghi chú hoặc đoạn mã Python..."
                      className="w-full bg-[#0d1018] border border-slate-700 focus:border-amber-400 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none"
                    />

                    <div className="flex justify-end space-x-2">
                      {editingNoteId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(null);
                            setNoteTitle('');
                            setNoteContent('');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs"
                        >
                          Hủy sửa
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={!!busyMessage}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center space-x-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{editingNoteId ? 'Lưu thay đổi' : 'Lưu ghi chú'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2">
                    {loadingNotes ? (
                      <div className="p-4 text-center text-xs text-slate-400">
                        Đang tải ghi chú từ Cloud Firestore...
                      </div>
                    ) : notes.length === 0 ? (
                      <div className="p-4 rounded-xl bg-[#111520] border border-slate-800 text-center text-xs text-slate-400">
                        Chưa có ghi chú nào trong tài khoản của bạn.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {notes.map((note) => {
                          const colorObj =
                            NOTE_COLORS.find((c) => c.id === note.color) || NOTE_COLORS[0];
                          return (
                            <div
                              key={note.id}
                              className={`p-3 rounded-xl border ${colorObj.cardClass} flex flex-col justify-between space-y-2`}
                            >
                              <div>
                                <div className="font-bold text-xs text-white flex items-center justify-between gap-2">
                                  <span className="truncate">{note.title}</span>
                                  <span className="text-[10px] font-normal text-slate-400 shrink-0">
                                    {formatDateTime(note.updatedAtMs)}
                                  </span>
                                </div>
                                <pre className="mt-1.5 text-[11px] font-mono text-slate-200 whitespace-pre-wrap break-words max-h-32 overflow-y-auto select-text">
                                  {note.content}
                                </pre>
                              </div>

                              <div className="flex items-center justify-between pt-2 border-t border-white/10">
                                <button
                                  onClick={() => {
                                    onInsertSnippetToEditor(note.content);
                                    onClose();
                                  }}
                                  className="text-[11px] text-emerald-300 hover:underline font-medium"
                                >
                                  Chèn vào Editor
                                </button>
                                <div className="flex items-center space-x-1">
                                  <button
                                    onClick={() => {
                                      setEditingNoteId(note.id);
                                      setNoteTitle(note.title);
                                      setNoteContent(note.content);
                                      setNoteColor(note.color);
                                    }}
                                    className="p-1 rounded hover:bg-black/25 text-slate-300"
                                    title="Chỉnh sửa"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() => handleDeleteNote(note)}
                                    className="p-1 rounded hover:bg-rose-950/60 text-rose-300"
                                    title="Xóa"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 4: GEMINI API KEY & APK SETTINGS */}
          {activeTab === 'settings' && (
            <div className="space-y-4">
              {/* Google Account Gemini AI Card (Google Play Mode) */}
              <div className="p-4 rounded-xl bg-[#191e2c] border border-sky-500/35 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 min-w-[200px]">
                    <h3 className="text-xs font-bold text-white flex items-center space-x-1.5">
                      <Sparkles className="w-4 h-4 text-sky-400" />
                      <span>Gemini AI bằng Tài khoản Google (Chuẩn Google Play)</span>
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                      Người dùng APK đăng nhập Google trực tiếp trên thiết bị và gọi Gemini AI bằng chính tài khoản Google của mình, không cần máy chủ Backend trung gian.
                    </p>
                    <p className="text-[11px] mt-1">
                      Trạng thái Google AI:{' '}
                      <span
                        className={
                          isGoogleUser && hasGoogleAiToken
                            ? 'text-emerald-300 font-semibold'
                            : isGoogleUser
                            ? 'text-amber-300 font-semibold'
                            : 'text-slate-400'
                        }
                      >
                        {isGoogleUser && hasGoogleAiToken
                          ? `Đã kích hoạt (${user?.email || 'Google Account'})`
                          : isGoogleUser
                          ? 'Đã đăng nhập Google — cần kích hoạt lại quyền AI cho phiên này'
                          : 'Chưa đăng nhập Google'}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center space-x-1.5 shrink-0">
                    {!user ? (
                      <button
                        onClick={() => void handleGoogleSignIn(false)}
                        disabled={authBusy}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs"
                      >
                        Đăng nhập Google
                      </button>
                    ) : isGoogleUser ? (
                      <button
                        onClick={() => void handleAuthorizeGoogleAi()}
                        disabled={authBusy}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs"
                      >
                        {hasGoogleAiToken ? 'Làm mới quyền AI' : 'Cấp quyền Gemini AI'}
                      </button>
                    ) : (
                      <button
                        onClick={() => void handleGoogleSignIn(true)}
                        disabled={authBusy}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs"
                      >
                        Đổi sang Google
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Gemini API Key Status Card */}
              <div className="p-4 rounded-xl bg-[#191e2c] border border-amber-500/35 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-white flex items-center space-x-1.5">
                      <Key className="w-4 h-4 text-amber-400" />
                      <span>Khóa Gemini API cá nhân (Tùy chọn • Lưu localStorage)</span>
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Trạng thái Trợ lý AI:{' '}
                      <span
                        className={
                          aiStatus === 'online'
                            ? 'text-emerald-300 font-semibold'
                            : 'text-amber-300 font-semibold'
                        }
                      >
                        {aiStatusTooltip}
                      </span>
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Khóa cá nhân:{' '}
                      <span className="font-mono text-amber-300">
                        {savedGeminiKey
                          ? `${savedGeminiKey.slice(0, 6)}...${savedGeminiKey.slice(-4)} (Đã lưu localStorage)`
                          : 'Chưa nhập khóa cá nhân'}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center space-x-1.5 shrink-0">
                    <button
                      onClick={onCheckAiStatus}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                    >
                      Kiểm tra
                    </button>
                    <button
                      onClick={() => {
                        onClose();
                        onOpenApiKeySettings();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
                    >
                      Nhập / Sửa Khóa Gemini
                    </button>
                  </div>
                </div>
              </div>

              {/* Optional Custom Backend Server URL (CPython 3.10 Linux Server on APK) */}
              {isMobileOrApk() && (
                <div className="p-4 rounded-xl bg-[#191e2c] border border-sky-700/50 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-sky-300 flex items-center space-x-1.5">
                      <Server className="w-4 h-4" />
                      <span>Máy Chủ CPython 3.10 Tùy Chọn (Không bắt buộc cho AI)</span>
                    </span>
                    {getCustomServerUrl() && (
                      <button
                        onClick={() => {
                          clearCustomServerUrl();
                          setServerInput('');
                          onServerUrlChanged();
                        }}
                        className="text-[11px] text-rose-400 hover:underline"
                      >
                        Xóa URL riêng
                      </button>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Đăng nhập Google, Pyodide WASM và Gemini AI đã chạy trực tiếp trên APK. Chỉ cần nhập URL nếu muốn chạy thêm CPython Linux từ xa:{' '}
                    <code className="text-sky-300">{getCustomServerUrl() || getApiBaseUrl()}</code>
                  </div>
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      value={serverInput}
                      onChange={(e) => setServerInput(e.target.value)}
                      placeholder="https://my-pydroid-server.onrender.com"
                      className="flex-1 bg-[#0d1018] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-400"
                    />
                    <button
                      onClick={handleSaveServerUrl}
                      disabled={testingServer}
                      className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold"
                    >
                      {testingServer ? 'Đang thử...' : 'Lưu URL'}
                    </button>
                  </div>
                </div>
              )}

              {/* APK Packager Shortcut */}
              <div className="p-4 rounded-xl bg-[#191e2c] border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-emerald-300 flex items-center space-x-1.5">
                    <Smartphone className="w-4 h-4" />
                    <span>Đóng gói Android APK / Google Play</span>
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Ứng dụng đã chuyển toàn bộ xác thực &amp; lưu trữ sang Firebase Authentication và Cloud Firestore.
                  </p>
                </div>
                <button
                  onClick={() => {
                    onClose();
                    onOpenApkModal();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                >
                  Mở Trình Đóng Gói APK
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Non-blocking Confirmation Overlay */}
        {confirmAction && (
          <div
            className="absolute inset-0 z-20 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setConfirmAction(null)}
          >
            <div
              className="w-full max-w-sm bg-[#1c2233] border border-slate-600 rounded-2xl p-4 shadow-2xl space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <h4 className="font-bold text-sm text-white">{confirmAction.title}</h4>
              <p className="text-xs text-slate-300 leading-relaxed">{confirmAction.message}</p>
              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-700">
                <button
                  onClick={() => setConfirmAction(null)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
                >
                  Hủy
                </button>
                <button
                  onClick={async () => {
                    const action = confirmAction.onConfirm;
                    setConfirmAction(null);
                    await action();
                  }}
                  className={`px-3.5 py-1.5 rounded-lg text-white font-bold text-xs ${
                    confirmAction.isDanger
                      ? 'bg-rose-600 hover:bg-rose-500'
                      : 'bg-cyan-600 hover:bg-cyan-500'
                  }`}
                >
                  {confirmAction.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
