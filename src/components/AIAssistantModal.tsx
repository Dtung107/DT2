import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Check,
  Copy,
  AlertCircle,
  Lightbulb,
  Code2,
  BookOpen,
  RotateCw,
  FileCheck,
  Send,
  Bot,
  User,
  MessageSquareCode,
  Bug,
  FileCode,
  ArrowRight,
  Key,
  BookmarkPlus,
  History,
} from 'lucide-react';
import { User as FirebaseUser } from 'firebase/auth';
import { AIDebugResult } from '../types';
import { prewarmAIServer, requestAIChatStream, ChatMessage } from '../services/geminiService';
import { deriveLessonTitle, LessonSource } from '../utils/cloudValidation';

interface AIAssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'chat' | 'debug' | 'explain';
  currentCode: string;
  activeFileName?: string;
  errorOutput?: string;
  debugResult: AIDebugResult | null;
  isLoadingDebug: boolean;
  onRetryDebug: (forceRefresh?: boolean) => void;
  onApplyFixedCode: (fixedCode: string) => void;
  explanationText: string;
  isLoadingExplain: boolean;
  onAskExplain: (forceRefresh?: boolean) => void;
  onInsertCodeToEditor: (snippet: string) => void;
  onOpenApiKeySettings?: () => void;
  onSaveLessonToCloud?: (lesson: {
    title: string;
    topic?: string;
    source: LessonSource;
    codeSnippet?: string;
    content: string;
  }) => Promise<{ ok: boolean; message: string }>;
  onOpenLessonHistory?: () => void;
  aiStatus?: 'online' | 'offline' | 'checking';
  aiSource?: 'server' | 'google_oauth' | 'direct_key' | 'none';
  firebaseUser?: FirebaseUser | null;
  hasGoogleAiToken?: boolean;
  onRequestGoogleAiAuth?: () => Promise<{ ok: boolean; message?: string }>;
  onOpenFirebaseAuth?: () => void;
}

function stripInternalAuthPrefix(text: string): string {
  return text
    .replace(/^⚠️\s*/i, '')
    .replace(/^Lỗi:\s*/i, '')
    .replace(/^GOOGLE_AI_REAUTH_REQUIRED:\s*/i, '')
    .replace(/^AI_AUTH_REQUIRED:\s*/i, '')
    .trim();
}

function isAuthActionableText(text: string): boolean {
  return (
    text.includes('GOOGLE_AI_REAUTH_REQUIRED') ||
    text.includes('AI_AUTH_REQUIRED') ||
    text.includes('PERMISSION_DENIED') ||
    text.includes('đăng nhập') ||
    text.includes('cấp quyền') ||
    text.includes('Kết nối lại Google AI') ||
    text.includes('Khóa API') ||
    text.includes('Khóa Gemini')
  );
}

const QUICK_SUGGESTIONS = [
  'Tạo bài giảng chi tiết về đoạn mã này',
  'Giải thích logic đoạn mã này',
  'Tối ưu hóa và sửa lỗi',
  'Mẫu vẽ đồ thị Matplotlib đẹp',
  'Mẫu Kivy GUI cho Android APK',
  'Cách dùng input() không bị treo',
];

export const AIAssistantModal: React.FC<AIAssistantModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'chat',
  currentCode,
  activeFileName,
  errorOutput,
  debugResult,
  isLoadingDebug,
  onRetryDebug,
  onApplyFixedCode,
  explanationText,
  isLoadingExplain,
  onAskExplain,
  onInsertCodeToEditor,
  onOpenApiKeySettings,
  onSaveLessonToCloud,
  onOpenLessonHistory,
  aiStatus = 'checking',
  aiSource = 'none',
  firebaseUser = null,
  hasGoogleAiToken = false,
  onRequestGoogleAiAuth,
  onOpenFirebaseAuth,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'debug' | 'explain'>(initialTab);
  const [authorizingGoogleAi, setAuthorizingGoogleAi] = useState(false);

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Xin chào! Tôi là Trợ Lý Lập Trình Python AI (Gemini Flash) của bạn. Bạn muốn hỏi về thuật toán, sửa lỗi cú pháp hay tạo bài giảng Python?',
      timestamp: Date.now(),
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [chatStatusText, setChatStatusText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [appliedDebug, setAppliedDebug] = useState(false);
  const [savingLessonId, setSavingLessonId] = useState<string | null>(null);
  const [lessonNotice, setLessonNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const isGoogleUser = Boolean(
    firebaseUser?.providerData?.some((p) => p.providerId === 'google.com')
  );

  const handleQuickGoogleAiAuth = async () => {
    if (!onRequestGoogleAiAuth || authorizingGoogleAi) return;
    setAuthorizingGoogleAi(true);
    try {
      const res = await onRequestGoogleAiAuth();
      setLessonNotice({
        ok: res.ok,
        text:
          res.message ||
          (res.ok
            ? 'Đã kết nối Gemini AI qua tài khoản Google!'
            : 'Chưa thể kích hoạt quyền Google AI.'),
      });
    } finally {
      setAuthorizingGoogleAi(false);
    }
  };

  const renderInlineAuthActions = () => (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      {isGoogleUser && onRequestGoogleAiAuth && (
        <button
          type="button"
          onClick={() => void handleQuickGoogleAiAuth()}
          disabled={authorizingGoogleAi}
          className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold flex items-center space-x-1.5 transition disabled:opacity-60"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{authorizingGoogleAi ? 'Đang kết nối...' : 'Kết nối lại Google AI'}</span>
        </button>
      )}
      {!firebaseUser && onOpenFirebaseAuth && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenFirebaseAuth();
          }}
          className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-900 text-[11px] font-bold flex items-center space-x-1.5 transition"
        >
          <span>Đăng nhập Google</span>
        </button>
      )}
      {onOpenApiKeySettings && (
        <button
          type="button"
          onClick={onOpenApiKeySettings}
          className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/50 text-amber-200 text-[11px] font-semibold flex items-center space-x-1.5 transition"
        >
          <Key className="w-3.5 h-3.5 text-amber-300" />
          <span>Nhập Khóa API</span>
        </button>
      )}
    </div>
  );

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  // Sync initial tab & pre-warm AI backend when opening; abort in-flight chat on close/unmount
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setLessonNotice(null);
      void prewarmAIServer();
      if (initialTab === 'chat') {
        const timer = setTimeout(() => chatInputRef.current?.focus(), 150);
        return () => clearTimeout(timer);
      }
    } else {
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
      setIsLoadingChat(false);
      setChatStatusText('');
      setLessonNotice(null);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isOpen && activeTab === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: isLoadingChat ? 'auto' : 'smooth' });
    }
  }, [messages, isOpen, activeTab, isLoadingChat]);

  if (!isOpen) return null;

  const handleSendChatMessage = async (textToSend?: string) => {
    const text = (textToSend || chatInput).trim();
    if (!text || isLoadingChat) return;

    const userMsg: ChatMessage = {
      id: Date.now().toString(),
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };

    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setChatInput('');
    setIsLoadingChat(true);
    setChatStatusText('Trợ lý AI đang kết nối...');

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const assistantId = (Date.now() + 1).toString();
    let accumulatedText = '';

    try {
      const recentMessages = newMessages
        .filter((m) => !(m.role === 'assistant' && m.content.startsWith('⚠️ ')))
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content }));
      const trimmedCode = currentCode.length > 4000 ? currentCode.slice(0, 4000) : currentCode;

      await requestAIChatStream(
        recentMessages,
        (chunk) => {
          accumulatedText += chunk;
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.id === assistantId) {
              return [...prev.slice(0, -1), { ...last, content: accumulatedText }];
            } else {
              return [
                ...prev,
                {
                  id: assistantId,
                  role: 'assistant',
                  content: accumulatedText,
                  timestamp: Date.now(),
                },
              ];
            }
          });
        },
        trimmedCode,
        {
          signal: controller.signal,
          onStatus: (status) => {
            if (!controller.signal.aborted) {
              setChatStatusText(status);
            }
          },
        }
      );
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }

      let friendlyError = 'Không thể kết nối đến Trợ lý AI lúc này. Vui lòng thử lại sau giây lát.';
      const raw = err?.message || '';
      if (raw.includes('GOOGLE_AI_REAUTH_REQUIRED') || raw.includes('AI_AUTH_REQUIRED')) {
        friendlyError = stripInternalAuthPrefix(raw);
      } else if (raw.includes('503') || raw.includes('high demand') || raw.includes('UNAVAILABLE') || raw.includes('quá tải')) {
        friendlyError = 'Hệ thống AI đang xử lý lượng yêu cầu cao. Bạn vui lòng nhấn gửi lại sau vài giây nhé!';
      } else if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
        friendlyError = 'Hệ thống AI đang tạm thời đạt giới hạn lưu lượng miễn phí. Vui lòng thử lại sau 1-2 phút nhé!';
      } else if (raw.includes('Model AI') || raw.includes('(400)') || raw.includes('(504)') || raw.includes('quá thời gian chờ')) {
        friendlyError = raw;
      } else if (raw.includes('HTML response') || raw.includes('404')) {
        friendlyError = 'Chưa kết nối được dịch vụ Gemini AI. Vui lòng đăng nhập tài khoản Google hoặc nhập Khóa Gemini API cá nhân để sử dụng trực tiếp.';
      } else if (
        raw.includes('Hết thời gian') ||
        raw.includes('Failed to fetch') ||
        raw.includes('NetworkError') ||
        raw.includes('Backend') ||
        raw.includes('API Key') ||
        raw.includes('Khóa') ||
        raw.includes('PERMISSION_DENIED') ||
        raw.includes('Google') ||
        raw.includes('không trả về nội dung') ||
        raw.includes('Lỗi kết nối')
      ) {
        friendlyError = stripInternalAuthPrefix(raw);
      }

      const errorMsg: ChatMessage = {
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: `⚠️ ${friendlyError}`,
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
        setIsLoadingChat(false);
        setChatStatusText('');
      }
    }
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleApplyFixed = () => {
    if (debugResult?.fixedCode) {
      onApplyFixedCode(debugResult.fixedCode);
      setAppliedDebug(true);
      setTimeout(() => {
        setAppliedDebug(false);
        onClose();
      }, 700);
    }
  };

  const extractCodeBlocks = (content: string) => {
    const regex = /```(?:python)?\s*([\s\S]*?)```/g;
    const blocks: string[] = [];
    let match;
    while ((match = regex.exec(content)) !== null) {
      blocks.push(match[1].trim());
    }
    return blocks;
  };

  const triggerSaveLesson = async (
    key: string,
    payload: {
      title: string;
      topic?: string;
      source: LessonSource;
      codeSnippet?: string;
      content: string;
    }
  ) => {
    if (!onSaveLessonToCloud || savingLessonId) return;
    setSavingLessonId(key);
    setLessonNotice(null);
    try {
      const res = await onSaveLessonToCloud(payload);
      setLessonNotice({ ok: res.ok, text: res.message });
    } finally {
      setSavingLessonId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] animate-in fade-in duration-200">
      <div
        className="w-full max-w-2xl h-full max-h-[760px] bg-[#161a25] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Title and Active AI Source */}
        <div className="px-3.5 sm:px-4 py-3 bg-[#1e2333] border-b border-slate-700/80 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-gradient-to-tr from-sky-500 via-indigo-500 to-amber-500 text-white shadow-md shrink-0">
              <Sparkles className="w-5 h-5 text-yellow-300" />
            </div>
            <div className="min-w-0">
              <h2 className="font-bold text-sm sm:text-base text-slate-100 flex items-center gap-1.5 truncate">
                <span className="truncate">Trợ Lý Lập Trình AI</span>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded-full text-[10px] bg-sky-500/20 text-sky-300 font-semibold border border-sky-500/30 shrink-0">
                  Gemini Flash AI
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {aiSource === 'google_oauth'
                  ? `Đang dùng tài khoản Google (${firebaseUser?.email || 'Google AI'})`
                  : aiSource === 'direct_key'
                  ? 'Đang dùng Khóa Gemini API cá nhân (Trực tiếp)'
                  : aiStatus === 'offline' && isGoogleUser && !hasGoogleAiToken
                  ? 'Đã đăng nhập Google — chạm "Kết nối lại Google AI" để kích hoạt'
                  : aiStatus === 'offline'
                  ? 'Đăng nhập Google hoặc nhập Khóa API để sử dụng Trợ lý AI'
                  : 'Gemini Flash AI • Gỡ lỗi & giải thích mã nguồn 24/7'}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-1">
            {onOpenLessonHistory && (
              <button
                onClick={() => {
                  onClose();
                  onOpenLessonHistory();
                }}
                title="Xem lịch sử bài giảng đã lưu trên Cloud"
                className="px-2 py-1 rounded-lg bg-indigo-950/50 hover:bg-indigo-900/60 border border-indigo-500/40 text-indigo-300 hover:text-indigo-200 transition text-[11px] font-medium flex items-center space-x-1"
              >
                <History className="w-3.5 h-3.5 text-indigo-300" />
                <span className="hidden sm:inline">Bài giảng</span>
              </button>
            )}

            {onOpenApiKeySettings && (
              <button
                onClick={onOpenApiKeySettings}
                title="Cài đặt Khóa Gemini API Key"
                className="px-2 py-1 rounded-lg bg-amber-950/40 hover:bg-amber-900/50 border border-amber-600/40 text-amber-300 hover:text-amber-200 transition text-[11px] font-medium flex items-center space-x-1"
              >
                <Key className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Khóa API</span>
              </button>
            )}

            <button
              onClick={() => {
                if (activeTab === 'chat') {
                  chatAbortRef.current?.abort();
                  chatAbortRef.current = null;
                  setIsLoadingChat(false);
                  setChatStatusText('');
                  setMessages([
                    {
                      id: 'welcome',
                      role: 'assistant',
                      content: 'Cuộc trò chuyện đã được làm mới. Bạn cần hỗ trợ gì?',
                      timestamp: Date.now(),
                    },
                  ]);
                } else if (activeTab === 'debug') {
                  onRetryDebug(true);
                } else {
                  onAskExplain(true);
                }
              }}
              title="Làm mới"
              className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition"
            >
              <RotateCw className={`w-4 h-4 ${(activeTab === 'debug' && isLoadingDebug) || (activeTab === 'explain' && isLoadingExplain) ? 'animate-spin text-sky-400' : ''}`} />
            </button>
            <button
              onClick={onClose}
              aria-label="Đóng Trợ lý AI"
              className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 3 Unified Tabs: Trò Chuyện (Chat), Gỡ Lỗi (Debug), Giải Thích (Explain) */}
        <div className="flex items-center bg-[#12151e] px-3 pt-2 border-b border-slate-800 text-xs shrink-0 overflow-x-auto no-scrollbar">
          <button
            onClick={() => {
              setLessonNotice(null);
              setActiveTab('chat');
            }}
            className={`pb-2 px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition ${
              activeTab === 'chat'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquareCode className="w-3.5 h-3.5 shrink-0" />
            <span>Trò Chuyện AI</span>
          </button>

          <button
            onClick={() => {
              setLessonNotice(null);
              setActiveTab('debug');
              if (!debugResult && !isLoadingDebug) {
                onRetryDebug(false);
              }
            }}
            className={`pb-2 px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition ${
              activeTab === 'debug'
                ? 'border-rose-500 text-rose-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Bug className="w-3.5 h-3.5 shrink-0" />
            <span>Gỡ Lỗi &amp; Sửa Mã</span>
          </button>

          <button
            onClick={() => {
              setLessonNotice(null);
              setActiveTab('explain');
              if (!isLoadingExplain) {
                onAskExplain(false);
              }
            }}
            className={`pb-2 px-3 font-semibold border-b-2 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition ${
              activeTab === 'explain'
                ? 'border-indigo-500 text-indigo-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Giải Thích Mã</span>
          </button>
        </div>

        {aiStatus === 'offline' && aiSource === 'none' && (
          <div className="mx-3 mt-2.5 px-3 py-2.5 rounded-xl border border-amber-500/40 bg-amber-950/35 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-[11.5px] leading-snug flex-1 min-w-[180px]">
              {isGoogleUser && !hasGoogleAiToken
                ? 'Bạn đã đăng nhập Google. Kích hoạt lại quyền Gemini AI để dùng trực tiếp bằng tài khoản Google.'
                : 'Đăng nhập bằng tài khoản Google hoặc nhập Khóa Gemini API cá nhân để sử dụng Trợ lý AI.'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {isGoogleUser && onRequestGoogleAiAuth && (
                <button
                  type="button"
                  onClick={() => void handleQuickGoogleAiAuth()}
                  disabled={authorizingGoogleAi}
                  className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] disabled:opacity-60"
                >
                  {authorizingGoogleAi ? 'Đang kết nối...' : 'Kết nối lại Google AI'}
                </button>
              )}
              {!firebaseUser && onOpenFirebaseAuth && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenFirebaseAuth();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-900 font-bold text-[11px]"
                >
                  Đăng nhập Google
                </button>
              )}
              {onOpenApiKeySettings && (
                <button
                  type="button"
                  onClick={onOpenApiKeySettings}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/40 border border-amber-500/50 text-amber-200 font-semibold text-[11px]"
                >
                  Khóa API
                </button>
              )}
            </div>
          </div>
        )}

        {lessonNotice && (
          <div
            className={`mx-3 mt-2.5 px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 shrink-0 ${
              lessonNotice.ok
                ? 'bg-emerald-950/45 border-emerald-500/45 text-emerald-200'
                : 'bg-rose-950/45 border-rose-500/45 text-rose-200'
            }`}
          >
            <span>{lessonNotice.text}</span>
            <button
              onClick={() => setLessonNotice(null)}
              aria-label="Đóng thông báo bài giảng"
              className="text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* TAB 1: TRÒ CHUYỆN AI (CHAT ASSISTANT) */}
        {activeTab === 'chat' && (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Quick Suggestions Chips */}
            <div className="px-3 py-1.5 bg-[#141722] border-b border-slate-800 flex items-center space-x-1.5 overflow-x-auto no-scrollbar shrink-0">
              <span className="text-[10px] text-amber-400 font-bold shrink-0 flex items-center space-x-1 pl-1">
                <Lightbulb className="w-3 h-3 text-amber-400" />
                <span>Gợi ý:</span>
              </span>
              {QUICK_SUGGESTIONS.map((sug, idx) => (
                <button
                  key={idx}
                  onClick={() => handleSendChatMessage(sug)}
                  className="shrink-0 px-2.5 py-1 rounded-full bg-[#1e2332] hover:bg-sky-950/60 hover:text-sky-300 border border-slate-700/80 text-[11px] text-slate-300 transition active:scale-95"
                >
                  {sug}
                </button>
              ))}
            </div>

            {/* Chat Thread */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const codeBlocks = !isUser ? extractCodeBlocks(msg.content) : [];

                return (
                  <div
                    key={msg.id}
                    className={`flex items-start space-x-2.5 ${isUser ? 'flex-row-reverse space-x-reverse' : ''}`}
                  >
                    <div
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 text-xs shadow ${
                        isUser
                          ? 'bg-amber-500 text-slate-950 font-bold'
                          : 'bg-gradient-to-tr from-sky-500 to-indigo-600 text-white'
                      }`}
                    >
                      {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                    </div>

                    <div
                      className={`max-w-[85%] rounded-2xl p-3 text-xs sm:text-sm leading-relaxed ${
                        isUser
                          ? 'bg-amber-500/20 text-amber-100 border border-amber-500/40 rounded-tr-none'
                          : 'bg-[#1e2332] text-slate-200 border border-slate-700/80 rounded-tl-none select-text'
                      }`}
                    >
                      <div className="whitespace-pre-wrap">{msg.content}</div>

                      {!isUser &&
                        msg.content.startsWith('⚠️ ') &&
                        isAuthActionableText(msg.content) &&
                        renderInlineAuthActions()}

                      {!isUser &&
                        msg.id !== 'welcome' &&
                        !msg.content.startsWith('⚠️ ') &&
                        (codeBlocks.length > 0 || (onSaveLessonToCloud && msg.content.length > 40)) && (
                          <div className="mt-2.5 pt-2 border-t border-slate-700/60 flex flex-wrap gap-2">
                            {codeBlocks.map((snippet, bIdx) => (
                              <div key={bIdx} className="flex items-center space-x-1.5">
                                <button
                                  onClick={() => {
                                    onInsertCodeToEditor(snippet);
                                    onClose();
                                  }}
                                  className="px-2.5 py-1 rounded bg-emerald-600/30 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-[11px] font-medium flex items-center space-x-1 transition active:scale-95"
                                >
                                  <FileCode className="w-3 h-3" />
                                  <span>Chèn mã vào Editor</span>
                                </button>

                                <button
                                  onClick={() => copyToClipboard(snippet, `${msg.id}_${bIdx}`)}
                                  className="px-2.5 py-1 rounded bg-slate-700/60 hover:bg-slate-700 text-slate-300 text-[11px] flex items-center space-x-1 transition"
                                >
                                  {copiedId === `${msg.id}_${bIdx}` ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>{copiedId === `${msg.id}_${bIdx}` ? 'Đã chép' : 'Sao chép'}</span>
                                </button>
                              </div>
                            ))}

                            {onSaveLessonToCloud && msg.content.length > 40 && !isLoadingChat && (
                              <button
                                onClick={() =>
                                  void triggerSaveLesson(`chat_${msg.id}`, {
                                    title: deriveLessonTitle(
                                      codeBlocks[0] || currentCode,
                                      msg.content,
                                      activeFileName
                                    ),
                                    topic: activeFileName,
                                    source: 'chat',
                                    codeSnippet: codeBlocks[0] || currentCode || undefined,
                                    content: msg.content,
                                  })
                                }
                                disabled={savingLessonId === `chat_${msg.id}`}
                                className="px-2.5 py-1 rounded bg-indigo-600/30 hover:bg-indigo-600 text-indigo-200 hover:text-white border border-indigo-500/40 text-[11px] font-medium flex items-center space-x-1 transition active:scale-95"
                              >
                                <BookmarkPlus className="w-3 h-3" />
                                <span>
                                  {savingLessonId === `chat_${msg.id}` ? 'Đang lưu...' : 'Lưu bài giảng'}
                                </span>
                              </button>
                            )}
                          </div>
                        )}
                    </div>
                  </div>
                );
              })}

              {isLoadingChat && messages[messages.length - 1]?.role !== 'assistant' && (
                <div className="flex items-center space-x-2 text-slate-400 text-xs py-2 pl-9">
                  <div className="w-4 h-4 rounded-full border-2 border-sky-400/30 border-t-sky-400 animate-spin shrink-0" />
                  <span>{chatStatusText || 'Trợ lý AI đang suy nghĩ câu trả lời...'}</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Chat Input Bar */}
            <div className="p-3 bg-[#1e2333] border-t border-slate-700/80 shrink-0">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSendChatMessage();
                }}
                className="flex items-center space-x-2"
              >
                <input
                  ref={chatInputRef}
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Nhập câu hỏi hoặc yêu cầu viết mã Python..."
                  disabled={isLoadingChat}
                  className="flex-1 bg-[#12141d] border border-slate-700 focus:border-sky-400 rounded-xl px-3.5 py-2 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!chatInput.trim() || isLoadingChat}
                  className="px-4 py-2 bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 active:from-sky-600 active:to-indigo-600 disabled:opacity-40 text-white rounded-xl font-semibold flex items-center space-x-1.5 shadow-lg transition active:scale-95 text-xs sm:text-sm"
                >
                  <span>Gửi</span>
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          </div>
        )}

        {/* TAB 2: GỠ LỖI & TỰ SỬA MÃ (AI DEBUGGER) */}
        {activeTab === 'debug' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
            {isLoadingDebug && !debugResult ? (
              <div className="py-16 flex flex-col items-center justify-center space-y-3 text-slate-400">
                <div className="w-12 h-12 rounded-full border-2 border-rose-500/20 border-t-rose-400 animate-spin" />
                <p className="text-sm font-medium text-slate-300">
                  AI đang quét Traceback và phân tích cú pháp...
                </p>
                <p className="text-xs text-slate-500">
                  Đang khởi tạo luồng phân tích thời gian thực
                </p>
              </div>
            ) : debugResult ? (
              <>
                {isLoadingDebug && (
                  <div className="px-3 py-1.5 rounded-lg bg-sky-950/40 border border-sky-700/40 flex items-center space-x-2 text-[11px] text-sky-300">
                    <div className="w-3 h-3 rounded-full border-2 border-sky-400/30 border-t-sky-400 animate-spin shrink-0" />
                    <span>AI đang tiếp tục hoàn thiện phân tích và mã sửa...</span>
                  </div>
                )}

                {/* Error Summary Banner */}
                <div className="p-3.5 rounded-xl bg-rose-950/30 border border-rose-800/50 flex items-start space-x-3">
                  <div className="p-2 rounded-lg bg-rose-900/50 text-rose-400 shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center space-x-2 flex-wrap gap-1">
                      <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-900/60 text-rose-200 border border-rose-700/60 font-mono">
                        {debugResult.errorType || 'Đang xác định lỗi...'}
                      </span>
                      {debugResult.lineNumber ? (
                        <span className="px-2 py-0.5 rounded text-xs bg-amber-950/60 text-amber-300 border border-amber-800/50 font-mono">
                          Dòng {debugResult.lineNumber}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm font-semibold text-slate-100 mt-1.5">
                      {debugResult.summary || 'Đang tóm tắt vấn đề...'}
                    </p>
                  </div>
                </div>

                {/* Explanation */}
                {(debugResult.explanation || isLoadingDebug) && (
                  <div className="p-3.5 rounded-xl bg-[#191d2a] border border-slate-800">
                    <h3 className="text-xs font-bold text-sky-400 uppercase tracking-wider mb-2 flex items-center space-x-1.5">
                      <Lightbulb className="w-3.5 h-3.5" />
                      <span>Nguyên Nhân &amp; Cách Khắc Phục</span>
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed whitespace-pre-line">
                      {debugResult.explanation
                        ? stripInternalAuthPrefix(debugResult.explanation)
                        : 'Đang phân tích nguyên nhân chi tiết...'}
                    </p>
                    {(debugResult.errorType === 'API Error' ||
                      isAuthActionableText(debugResult.explanation || '')) &&
                      renderInlineAuthActions()}
                  </div>
                )}

                {/* Fixed Code Box */}
                {debugResult.fixedCode && (
                  <div className="rounded-xl bg-[#11131a] border border-slate-700/80 overflow-hidden shadow-inner">
                    <div className="px-3 py-2 bg-[#1b202e] border-b border-slate-700/70 flex items-center justify-between text-xs">
                      <span className="font-semibold text-emerald-400 flex items-center space-x-1.5">
                        <Code2 className="w-4 h-4" />
                        <span>Mã Nguồn Đã Được AI Sửa Hoàn Chỉnh</span>
                      </span>
                      <button
                        onClick={() => copyToClipboard(debugResult.fixedCode, 'fixed')}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center space-x-1 text-[11px]"
                      >
                        {copiedId === 'fixed' ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedId === 'fixed' ? 'Đã sao chép' : 'Sao chép'}</span>
                      </button>
                    </div>
                    <pre className="p-3 text-xs font-mono text-emerald-200 bg-[#0c0e14] overflow-x-auto max-h-56 leading-relaxed select-text">
                      {debugResult.fixedCode}
                    </pre>
                  </div>
                )}

                {/* Switch to Chat / Save Debug Lesson */}
                {!isLoadingDebug && (
                  <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-[#171b28] rounded-xl border border-slate-800 text-xs">
                    <span className="text-slate-400">Lưu kinh nghiệm sửa lỗi hoặc hỏi thêm?</span>
                    <div className="flex items-center space-x-2">
                      {onSaveLessonToCloud && (
                        <button
                          onClick={() =>
                            void triggerSaveLesson('debug', {
                              title: `${debugResult.errorType}: ${debugResult.summary}`.slice(0, 150),
                              topic: activeFileName,
                              source: 'debug',
                              codeSnippet: debugResult.fixedCode || currentCode,
                              content: `${debugResult.summary}\n\n${debugResult.explanation}`,
                            })
                          }
                          disabled={savingLessonId === 'debug'}
                          className="px-3 py-1 bg-indigo-600/30 hover:bg-indigo-600 text-indigo-200 hover:text-white rounded-lg font-medium flex items-center space-x-1 transition"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          <span>{savingLessonId === 'debug' ? 'Đang lưu...' : 'Lưu bài giảng'}</span>
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setActiveTab('chat');
                          handleSendChatMessage(`Tôi đang gặp lỗi ${debugResult.errorType}: "${debugResult.summary}". Bạn có thể giải thích chi tiết hơn cho tôi không?`);
                        }}
                        className="px-3 py-1 bg-sky-600/30 hover:bg-sky-600 text-sky-200 hover:text-white rounded-lg font-medium flex items-center space-x-1 transition"
                      >
                        <span>Hỏi AI trong Chat</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="py-12 text-center text-slate-400 text-xs space-y-3">
                <p>Không phát hiện lỗi runtime nào gần đây.</p>
                <button
                  onClick={() => onRetryDebug(false)}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold inline-flex items-center space-x-1.5 shadow"
                >
                  <Bug className="w-4 h-4" />
                  <span>Quét &amp; Kiểm tra mã nguồn hiện tại</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: GIẢI THÍCH MÃ NGUỒN & TẠO BÀI GIẢNG (EXPLAIN) */}
        {activeTab === 'explain' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">

            {isLoadingExplain && !explanationText ? (
              <div className="py-14 flex flex-col items-center justify-center space-y-2 text-slate-400">
                <div className="w-8 h-8 rounded-full border-2 border-indigo-500/20 border-t-indigo-400 animate-spin" />
                <p className="text-xs">AI đang phân tích &amp; soạn bài giảng cho mã nguồn...</p>
              </div>
            ) : explanationText ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-indigo-300 flex items-center space-x-1.5">
                    <BookOpen className="w-4 h-4" />
                    <span>Giải thích &amp; Bài giảng Python</span>
                  </span>
                  <div className="flex items-center space-x-2">
                    <button
                      onClick={() => copyToClipboard(explanationText, 'explain_text')}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center space-x-1"
                    >
                      {copiedId === 'explain_text' ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedId === 'explain_text' ? 'Đã chép' : 'Sao chép'}</span>
                    </button>

                    {onSaveLessonToCloud && !isLoadingExplain && (
                      <button
                        onClick={() =>
                          void triggerSaveLesson('explain', {
                            title: deriveLessonTitle(currentCode, explanationText, activeFileName),
                            topic: activeFileName,
                            source: 'explain',
                            codeSnippet: currentCode,
                            content: explanationText,
                          })
                        }
                        disabled={savingLessonId === 'explain'}
                        className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] flex items-center space-x-1 shadow"
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        <span>
                          {savingLessonId === 'explain' ? 'Đang lưu...' : 'Lưu vào Lịch sử bài giảng'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#191d2a] border border-slate-800 text-xs sm:text-sm text-slate-200 leading-relaxed whitespace-pre-wrap select-text">
                  {explanationText.startsWith('Lỗi:')
                    ? stripInternalAuthPrefix(explanationText)
                    : explanationText}
                  {explanationText.startsWith('Lỗi:') &&
                    isAuthActionableText(explanationText) &&
                    renderInlineAuthActions()}
                </div>
              </div>
            ) : (
              <div className="py-10 text-center">
                <button
                  onClick={() => onAskExplain(false)}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold inline-flex items-center space-x-2 shadow"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Yêu cầu AI giải thích &amp; tạo bài giảng</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Footer (Apply button when on debug tab) */}
        {activeTab === 'debug' && debugResult?.fixedCode && (
          <div className="px-4 py-2.5 bg-[#1e2333] border-t border-slate-700/80 flex items-center justify-between shrink-0">
            <button
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition"
            >
              Đóng
            </button>

            <button
              onClick={handleApplyFixed}
              disabled={appliedDebug || isLoadingDebug}
              className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white font-bold text-xs flex items-center space-x-1.5 shadow-lg active:scale-95 transition"
            >
              {appliedDebug ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>Đã áp dụng vào Editor!</span>
                </>
              ) : (
                <>
                  <FileCheck className="w-4 h-4" />
                  <span>{isLoadingDebug ? 'Đang tạo mã sửa...' : 'Áp Dụng Mã Đã Sửa Vào Editor'}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
