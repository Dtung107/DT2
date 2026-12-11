import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  signInWithCredential,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendEmailVerification,
  sendPasswordResetEmail,
  onAuthStateChanged,
  reauthenticateWithPopup,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { Capacitor, PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import firebaseConfig from '../../firebase-applet-config.json';
import { CodeFile, EngineType } from '../types';
import { SyntaxTheme, TerminalTheme, normalizeTerminalTheme } from '../types/theme';
import { ShortcutKey, KeySize } from '../types/shortcuts';
import {
  getApiBaseUrl,
  hasReachablePublicBackendOnApk,
  isMobileOrApk,
  fetchWithTimeout,
  wakeBackendServer,
} from '../utils/apiConfig';
import {
  LessonSource,
  NoteColor,
  generateSafeDocId,
  isValidFirestoreId,
  makeDeterministicProjectId,
  sanitizeWorkspaceSettingsInput,
  validateLessonInput,
  validateNoteInput,
  validatePythonProjectInput,
} from '../utils/cloudValidation';
import { GEMINI_OAUTH_SCOPES } from '../utils/geminiDirect';

// =============================================================================
// Native Android Google Auth Capacitor Plugin Bridge (No Backend Required)
// =============================================================================
interface NativeGoogleAuthSignInResult {
  idToken: string;
  accessToken?: string;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  scopeError?: string;
}

interface NativeGoogleAuthPlugin {
  signIn(options: {
    webClientId: string;
    switchAccount?: boolean;
    scopes?: string[];
  }): Promise<NativeGoogleAuthSignInResult>;
  authorizeScopes(options: { scopes: string[] }): Promise<{ accessToken?: string }>;
  signOut(): Promise<void>;
}

const NativeGoogleAuth = registerPlugin<NativeGoogleAuthPlugin>('NativeGoogleAuth');

// =============================================================================
// Firebase Initialization (Always pass firebaseConfig.firestoreDatabaseId!)
// =============================================================================
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
const firestoreDbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDbId ? getFirestore(app, firestoreDbId) : getFirestore(app);

// GoogleAuthProvider includes identity + Gemini AI OAuth scope for user-account AI calls.
const googleProvider = new GoogleAuthProvider();
for (const scope of GEMINI_OAUTH_SCOPES) {
  googleProvider.addScope(scope);
}
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

// Strictly in-memory Google OAuth access token (never persisted to localStorage/sessionStorage)
let cachedGoogleAccessToken: string | null = null;
let cachedGoogleAccessTokenExpiresAt = 0;
const googleAiTokenListeners = new Set<() => void>();

function notifyGoogleAiTokenListeners(): void {
  for (const listener of googleAiTokenListeners) {
    try {
      listener();
    } catch {}
  }
}

export function setInMemoryGoogleAccessToken(
  token: string | null | undefined,
  expiresInSec = 3300
): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (clean) {
    cachedGoogleAccessToken = clean;
    cachedGoogleAccessTokenExpiresAt = Date.now() + expiresInSec * 1000;
  } else {
    cachedGoogleAccessToken = null;
    cachedGoogleAccessTokenExpiresAt = 0;
  }
  notifyGoogleAiTokenListeners();
}

export function getGoogleOAuthAccessToken(): string | null {
  if (!cachedGoogleAccessToken) return null;
  if (cachedGoogleAccessTokenExpiresAt && Date.now() > cachedGoogleAccessTokenExpiresAt) {
    cachedGoogleAccessToken = null;
    cachedGoogleAccessTokenExpiresAt = 0;
    notifyGoogleAiTokenListeners();
    return null;
  }
  return cachedGoogleAccessToken;
}

export function clearGoogleOAuthAccessToken(): void {
  if (cachedGoogleAccessToken !== null || cachedGoogleAccessTokenExpiresAt !== 0) {
    cachedGoogleAccessToken = null;
    cachedGoogleAccessTokenExpiresAt = 0;
    notifyGoogleAiTokenListeners();
  }
}

export function subscribeGoogleAiTokenStatus(listener: () => void): () => void {
  googleAiTokenListeners.add(listener);
  return () => {
    googleAiTokenListeners.delete(listener);
  };
}

export function hasGoogleProviderSignedIn(user?: User | null): boolean {
  const target = user !== undefined ? user : auth.currentUser;
  if (!target) return false;
  return Boolean(target.providerData?.some((p) => p.providerId === 'google.com'));
}

// Startup Firestore connection validation
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// =============================================================================
// Structured Firestore Error Handler (Mandatory per Firebase Integration Spec)
// =============================================================================
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirestoreUiError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    const inner = parsed?.error || raw;
    if (inner.includes('Missing or insufficient permissions') || inner.includes('permission-denied')) {
      if (auth.currentUser && !auth.currentUser.emailVerified) {
        return 'Tài khoản Email chưa xác thực. Vui lòng mở hộp thư xác thực email rồi bấm "Tôi đã xác thực".';
      }
      return 'Không có quyền truy cập dữ liệu đám mây này. Vui lòng đăng nhập lại.';
    }
    if (inner.includes('the client is offline') || inner.includes('unavailable')) {
      return 'Thiết bị đang ngoại tuyến hoặc không thể kết nối Cloud Firestore.';
    }
    return inner || fallback;
  } catch {
    if (raw.includes('Missing or insufficient permissions') || raw.includes('permission-denied')) {
      if (auth.currentUser && !auth.currentUser.emailVerified) {
        return 'Tài khoản Email chưa xác thực. Vui lòng xác thực email trước khi đồng bộ Firestore.';
      }
      return 'Không đủ quyền thực hiện thao tác Firestore này.';
    }
    return raw || fallback;
  }
}

// =============================================================================
// Capacitor APK Browser Handoff Helpers (Firebase Auth via Chrome Custom Tabs)
// =============================================================================
let pendingApkAuthState: string | null = null;
let pendingApkBackendBase: string | null = null;
let apkEventHandler: ((evt: { type: 'success' | 'error'; message: string }) => void) | undefined;

export const isNativeCapacitor = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

export const shouldUseApkBrowserAuth = (): boolean => {
  return isNativeCapacitor() || isMobileOrApk();
};

export const hasPendingApkAuth = (): boolean => !!pendingApkAuthState;

export const setApkAuthEventListener = (
  listener?: (evt: { type: 'success' | 'error'; message: string }) => void
) => {
  apkEventHandler = listener;
};

function generateRandomState(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function claimApkHandoff(params: {
  code?: string;
  state?: string;
  baseUrl?: string;
  silentIfNotReady?: boolean;
}): Promise<User | null> {
  const baseUrl = (params.baseUrl || pendingApkBackendBase || getApiBaseUrl())
    .trim()
    .replace(/\/+$/, '');
  if (!baseUrl) {
    if (!params.silentIfNotReady) {
      throw new Error('Chưa cấu hình URL máy chủ Backend công khai.');
    }
    return null;
  }

  const queryParams = new URLSearchParams();
  if (params.code) queryParams.set('code', params.code);
  if (params.state) queryParams.set('state', params.state);

  const res = await fetchWithTimeout(
    `${baseUrl}/api/apk-auth/handoff?${queryParams.toString()}`,
    { method: 'GET', cache: 'no-store' },
    12000
  );

  if (res.status === 404) {
    if (params.silentIfNotReady) return null;
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'Mã xác nhận không đúng hoặc đã hết hạn.');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Không thể xác thực phiên APK (${res.status}).`);
  }

  const data = await res.json();
  if (!data?.ready || (!data?.idToken && !data?.accessToken)) {
    if (params.silentIfNotReady) return null;
    throw new Error('Phiên đăng nhập Google chưa trả về mã xác thực Firebase hợp lệ.');
  }

  pendingApkAuthState = null;
  pendingApkBackendBase = null;

  if (isNativeCapacitor()) {
    Browser.close().catch(() => {});
  }

  const cred = GoogleAuthProvider.credential(
    data.idToken || null,
    data.accessToken || null
  );
  const userCred = await signInWithCredential(auth, cred);
  if (data.accessToken) {
    setInMemoryGoogleAccessToken(data.accessToken);
  }

  apkEventHandler?.({
    type: 'success',
    message: `Đã đăng nhập Firebase thành công (${userCred.user.email || userCred.user.displayName || 'Google Account'}).`,
  });

  return userCred.user;
}

export const submitManualApkAuthCode = async (code: string): Promise<User | null> => {
  const cleanCode = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleanCode.length < 6) {
    throw new Error('Vui lòng nhập đầy đủ mã xác nhận 8 ký tự hiển thị trên trình duyệt.');
  }
  return await claimApkHandoff({
    code: cleanCode,
    state: pendingApkAuthState || undefined,
    silentIfNotReady: false,
  });
};

export const pollPendingApkAuth = async (): Promise<User | null> => {
  if (!pendingApkAuthState) return null;
  return await claimApkHandoff({
    state: pendingApkAuthState,
    silentIfNotReady: true,
  });
};

// =============================================================================
// Firebase Authentication API (Google + Email/Password)
// =============================================================================
export interface AuthStateSnapshot {
  authReady: boolean;
  user: User | null;
}

export const initFirebaseAuth = (
  onChange: (snapshot: AuthStateSnapshot) => void
): (() => void) => {
  let active = true;

  if (!isNativeCapacitor()) {
    getRedirectResult(auth)
      .then((result) => {
        if (result) {
          const cred = GoogleAuthProvider.credentialFromResult(result);
          if (cred?.accessToken) {
            setInMemoryGoogleAccessToken(cred.accessToken);
          }
        }
      })
      .catch((err) => {
        console.warn('Firebase redirect sign-in check failed:', err);
      });
  }

  const unsubAuth = onAuthStateChanged(auth, (user) => {
    if (!active) return;
    if (!user) {
      clearGoogleOAuthAccessToken();
    }
    onChange({ authReady: true, user });
  });

  const capListeners: Promise<PluginListenerHandle>[] = [];

  if (isNativeCapacitor()) {
    capListeners.push(
      CapacitorApp.addListener('appUrlOpen', async ({ url }) => {
        if (!url || !url.startsWith('org.pydroid3.web://auth')) return;
        try {
          const parsed = new URL(url);
          const code = parsed.searchParams.get('code') || '';
          const state = parsed.searchParams.get('state') || '';
          if (pendingApkAuthState && state && state !== pendingApkAuthState) {
            apkEventHandler?.({
              type: 'error',
              message: 'Phiên đăng nhập không khớp state bảo mật. Vui lòng thử lại.',
            });
            return;
          }
          await claimApkHandoff({
            code: code || undefined,
            state: state || pendingApkAuthState || undefined,
            silentIfNotReady: false,
          });
        } catch (err: any) {
          apkEventHandler?.({
            type: 'error',
            message: err?.message || 'Không thể hoàn tất đăng nhập từ liên kết trả về.',
          });
        }
      })
    );

    capListeners.push(
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && pendingApkAuthState) {
          claimApkHandoff({
            state: pendingApkAuthState,
            silentIfNotReady: true,
          }).catch(() => {});
        }
      })
    );

    capListeners.push(
      Browser.addListener('browserFinished', () => {
        if (pendingApkAuthState) {
          claimApkHandoff({
            state: pendingApkAuthState,
            silentIfNotReady: true,
          }).catch(() => {});
        }
      })
    );
  }

  return () => {
    active = false;
    unsubAuth();
    for (const handlePromise of capListeners) {
      handlePromise.then((h) => h.remove()).catch(() => {});
    }
  };
};

function mapNativeGoogleAuthError(err: any): Error {
  const raw = err?.message || String(err || '');
  if (raw.includes('CANCELLED:')) {
    const cleanErr: any = new Error('Bạn đã hủy đăng nhập Google.');
    cleanErr.code = 'auth/popup-closed-by-user';
    return cleanErr;
  }
  if (raw.includes('DEVELOPER_ERROR:')) {
    const cleanErr: any = new Error(raw.replace('DEVELOPER_ERROR:', '').trim());
    cleanErr.code = 'apk/developer-error';
    return cleanErr;
  }
  if (raw.includes('NETWORK_ERROR:')) {
    const cleanErr: any = new Error(raw.replace('NETWORK_ERROR:', '').trim());
    cleanErr.code = 'auth/network-request-failed';
    return cleanErr;
  }
  return err instanceof Error ? err : new Error(raw);
}

function isNativePluginUnimplemented(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || err || '');
  return (
    code === 'UNIMPLEMENTED' ||
    msg.includes('not implemented') ||
    msg.includes('UNIMPLEMENTED')
  );
}

export const signInWithGoogleAccount = async (
  options: {
    switchAccount?: boolean;
    bypassWakeCheck?: boolean;
    onProgress?: (msg: string) => void;
  } = {}
): Promise<User | null> => {
  if (options.switchAccount) {
    pendingApkAuthState = null;
    pendingApkBackendBase = null;
    clearGoogleOAuthAccessToken();
    await auth.signOut().catch(() => {});
  }

  // Primary Android APK path: Native Google Sign-In directly inside the app (no private backend required)
  if (isNativeCapacitor()) {
    const webClientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId || '';
    if (!webClientId) {
      throw new Error('Thiếu cấu hình oAuthClientId trong firebase-applet-config.json.');
    }

    try {
      options.onProgress?.('Đang mở đăng nhập Google trên thiết bị...');
      const nativeRes = await NativeGoogleAuth.signIn({
        webClientId,
        switchAccount: !!options.switchAccount,
        scopes: [...GEMINI_OAUTH_SCOPES],
      });

      const cred = GoogleAuthProvider.credential(
        nativeRes.idToken || null,
        nativeRes.accessToken || null
      );
      const userCred = await signInWithCredential(auth, cred);
      if (nativeRes.accessToken) {
        setInMemoryGoogleAccessToken(nativeRes.accessToken);
      }
      return userCred.user;
    } catch (nativeErr: any) {
      if (!isNativePluginUnimplemented(nativeErr)) {
        throw mapNativeGoogleAuthError(nativeErr);
      }

      // Legacy APK fallback: only use Chrome Custom Tabs handoff if a public custom backend exists
      if (!hasReachablePublicBackendOnApk()) {
        const err: any = new Error(
          'Bản APK hiện tại chưa có plugin NativeGoogleAuth mới. Vui lòng build lại APK mới từ GitHub Actions (hoặc nhập URL máy chủ tùy chỉnh) để đăng nhập Google.'
        );
        err.code = 'apk/plugin-update-required';
        throw err;
      }

      const baseUrl = getApiBaseUrl();
      if (!options.bypassWakeCheck) {
        options.onProgress?.(`Đang kết nối tới máy chủ ${baseUrl}...`);
        const wake = await wakeBackendServer(baseUrl, {
          timeoutMs: 60000,
          onProgress: options.onProgress,
        });
        if (!wake.ok) {
          const err: any = new Error(
            `Không thể kết nối tới máy chủ (${baseUrl}): ${wake.errorDetail}.`
          );
          err.code = 'APK_BACKEND_UNREACHABLE';
          throw err;
        }
      }

      const state = generateRandomState();
      pendingApkAuthState = state;
      pendingApkBackendBase = baseUrl;

      const switchFlag = options.switchAccount ? '&switch=1' : '';
      const authBridgeUrl = `${baseUrl}/?apk_auth=1&state=${encodeURIComponent(state)}&scheme=${encodeURIComponent('org.pydroid3.web')}${switchFlag}`;
      await Browser.open({ url: authBridgeUrl });
      return null;
    }
  }

  try {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, googleProvider);
    const cred = GoogleAuthProvider.credentialFromResult(result);
    if (cred?.accessToken) {
      setInMemoryGoogleAccessToken(cred.accessToken);
    }
    return result.user;
  } catch (error: any) {
    const code = error?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw error;
  }
};

export const requestGoogleAiAuthorization = async (): Promise<string | null> => {
  if (isNativeCapacitor()) {
    try {
      const res = await NativeGoogleAuth.authorizeScopes({
        scopes: [...GEMINI_OAUTH_SCOPES],
      });
      if (res?.accessToken) {
        setInMemoryGoogleAccessToken(res.accessToken);
        return res.accessToken;
      }
      return null;
    } catch (err: any) {
      if (isNativePluginUnimplemented(err)) {
        throw new Error(
          'Phiên bản APK này chưa hỗ trợ cấp quyền Gemini AI trực tiếp. Hãy cập nhật bản APK mới hoặc nhập Khóa Gemini API.'
        );
      }
      throw mapNativeGoogleAuthError(err);
    }
  }

  googleProvider.setCustomParameters({ prompt: 'consent' });
  try {
    const result =
      auth.currentUser && hasGoogleProviderSignedIn(auth.currentUser)
        ? await reauthenticateWithPopup(auth.currentUser, googleProvider)
        : await signInWithPopup(auth, googleProvider);
    const cred = GoogleAuthProvider.credentialFromResult(result);
    if (cred?.accessToken) {
      setInMemoryGoogleAccessToken(cred.accessToken);
      return cred.accessToken;
    }
    return null;
  } finally {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
  }
};

export const signInWithEmailPassword = async (
  email: string,
  password: string
): Promise<User> => {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  return result.user;
};

export const registerWithEmailPassword = async (
  email: string,
  password: string,
  displayName?: string
): Promise<User> => {
  const trimmedEmail = email.trim();
  const result = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
  const cleanName =
    displayName?.trim() || trimmedEmail.split('@')[0] || 'Python Developer';

  await updateProfile(result.user, {
    displayName: cleanName.slice(0, 120),
  }).catch(() => {});

  await sendEmailVerification(result.user).catch(() => {});
  return result.user;
};

export const resendUserEmailVerification = async (): Promise<void> => {
  if (!auth.currentUser) {
    throw new Error('Bạn chưa đăng nhập.');
  }
  await sendEmailVerification(auth.currentUser);
};

export const refreshFirebaseUser = async (): Promise<User | null> => {
  const user = auth.currentUser;
  if (!user) return null;
  await user.reload();
  await user.getIdToken(true);
  return auth.currentUser;
};

export const sendFirebasePasswordReset = async (email: string): Promise<void> => {
  await sendPasswordResetEmail(auth, email.trim());
};

export const firebaseSignOut = async (): Promise<void> => {
  pendingApkAuthState = null;
  pendingApkBackendBase = null;
  ensuredProfileUids.clear();
  clearGoogleOAuthAccessToken();
  if (isNativeCapacitor()) {
    await NativeGoogleAuth.signOut().catch(() => {});
  }
  await auth.signOut();
};

export const getCurrentFirebaseUser = (): User | null => auth.currentUser;

// =============================================================================
// Cloud Firestore Data Types & Timestamp Helpers
// =============================================================================
export interface CloudPythonProject {
  id: string;
  ownerId: string;
  name: string;
  content: string;
  description?: string;
  lineCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudLessonRecord {
  id: string;
  ownerId: string;
  title: string;
  topic?: string;
  source: LessonSource;
  codeSnippet?: string;
  content: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudNoteItem {
  id: string;
  ownerId: string;
  title: string;
  content: string;
  color: NoteColor;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudWorkspaceSettings {
  ownerId: string;
  fontSize: number;
  terminalFontSize: number;
  keySize: KeySize;
  engine: EngineType;
  syntaxTheme?: SyntaxTheme;
  terminalTheme?: TerminalTheme;
  shortcuts?: ShortcutKey[];
  updatedAtMs: number;
}

function toMillis(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (ts && typeof (ts as any).toMillis === 'function') return (ts as any).toMillis();
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

const ensuredProfileUids = new Set<string>();

export async function ensureUserProfileDoc(user: User): Promise<void> {
  if (!user?.uid || !user.emailVerified) return;
  if (ensuredProfileUids.has(user.uid)) return;

  const path = `users/${user.uid}`;
  const docRef = doc(db, 'users', user.uid);
  const email = (user.email || 'user@pydroid.local').slice(0, 320);
  const displayName = (
    user.displayName?.trim() ||
    email.split('@')[0] ||
    'Python Developer'
  ).slice(0, 120);
  const authProvider = user.providerData?.some((p) => p.providerId === 'google.com')
    ? 'google'
    : 'password';
  const photoURL = user.photoURL ? user.photoURL.slice(0, 1024) : undefined;

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        uid: user.uid,
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        authProvider,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        authProvider,
        updatedAt: serverTimestamp(),
      });
    }
    ensuredProfileUids.add(user.uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function requireVerifiedUid(): string {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Vui lòng đăng nhập tài khoản Firebase để sử dụng lưu trữ đám mây.');
  }
  if (!user.emailVerified) {
    throw new Error(
      'Tài khoản Email chưa xác thực. Vui lòng bấm liên kết xác thực trong hộp thư của bạn rồi thử lại.'
    );
  }
  return user.uid;
}

// =============================================================================
// 1. Python Projects CRUD (users/{uid}/projects)
// =============================================================================
export async function listCloudProjects(maxItems = 60): Promise<CloudPythonProject[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/projects`;

  try {
    const q = query(
      collection(db, 'users', uid, 'projects'),
      where('ownerId', '==', uid),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const items: CloudPythonProject[] = snap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        name: String(data.name || 'script.py'),
        content: String(data.content || ''),
        description: typeof data.description === 'string' ? data.description : undefined,
        lineCount:
          typeof data.lineCount === 'number'
            ? data.lineCount
            : String(data.content || '').split('\n').length,
        createdAtMs: toMillis(data.createdAt),
        updatedAtMs: toMillis(data.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudProject(input: {
  projectId?: string;
  name: string;
  content: string;
  description?: string;
}): Promise<CloudPythonProject> {
  const user = auth.currentUser;
  const uid = requireVerifiedUid();
  if (user) {
    await ensureUserProfileDoc(user);
  }

  const validated = validatePythonProjectInput({
    ownerId: uid,
    name: input.name,
    content: input.content,
    description: input.description,
  });
  if (validated.ok === false) {
    throw new Error(validated.error);
  }

  const docId =
    input.projectId && isValidFirestoreId(input.projectId)
      ? input.projectId
      : makeDeterministicProjectId(validated.data.name);

  const path = `users/${uid}/projects/${docId}`;
  const docRef = doc(db, 'users', uid, 'projects', docId);

  try {
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      await updateDoc(docRef, {
        name: validated.data.name,
        content: validated.data.content,
        ...(validated.data.description ? { description: validated.data.description } : {}),
        lineCount: validated.data.lineCount,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        ...validated.data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const now = Date.now();
    return {
      id: docId,
      ownerId: uid,
      name: validated.data.name,
      content: validated.data.content,
      description: validated.data.description,
      lineCount: validated.data.lineCount,
      createdAtMs: existingSnap.exists()
        ? toMillis(existingSnap.data()?.createdAt) || now
        : now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudProject(projectId: string): Promise<void> {
  const uid = requireVerifiedUid();
  if (!isValidFirestoreId(projectId)) {
    throw new Error('ID dự án không hợp lệ.');
  }
  const path = `users/${uid}/projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =============================================================================
// 2. Lesson History CRUD (users/{uid}/lessons)
// =============================================================================
export async function listCloudLessons(maxItems = 50): Promise<CloudLessonRecord[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/lessons`;

  try {
    const q = query(
      collection(db, 'users', uid, 'lessons'),
      where('ownerId', '==', uid),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const items: CloudLessonRecord[] = snap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        title: String(data.title || 'Bài giảng Python'),
        topic: typeof data.topic === 'string' ? data.topic : undefined,
        source: (data.source as LessonSource) || 'explain',
        codeSnippet: typeof data.codeSnippet === 'string' ? data.codeSnippet : undefined,
        content: String(data.content || ''),
        createdAtMs: toMillis(data.createdAt),
        updatedAtMs: toMillis(data.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudLesson(input: {
  lessonId?: string;
  title: string;
  topic?: string;
  source: LessonSource;
  codeSnippet?: string;
  content: string;
}): Promise<CloudLessonRecord> {
  const user = auth.currentUser;
  const uid = requireVerifiedUid();
  if (user) {
    await ensureUserProfileDoc(user);
  }

  const validated = validateLessonInput({
    ownerId: uid,
    title: input.title,
    topic: input.topic,
    source: input.source,
    codeSnippet: input.codeSnippet,
    content: input.content,
  });
  if (validated.ok === false) {
    throw new Error(validated.error);
  }

  const docId =
    input.lessonId && isValidFirestoreId(input.lessonId)
      ? input.lessonId
      : generateSafeDocId('lesson');

  const path = `users/${uid}/lessons/${docId}`;
  const docRef = doc(db, 'users', uid, 'lessons', docId);

  try {
    const existingSnap = input.lessonId ? await getDoc(docRef) : null;
    if (existingSnap?.exists()) {
      await updateDoc(docRef, {
        title: validated.data.title,
        ...(validated.data.topic ? { topic: validated.data.topic } : {}),
        ...(validated.data.codeSnippet ? { codeSnippet: validated.data.codeSnippet } : {}),
        content: validated.data.content,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        ...validated.data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const now = Date.now();
    return {
      id: docId,
      ownerId: uid,
      title: validated.data.title,
      topic: validated.data.topic,
      source: validated.data.source,
      codeSnippet: validated.data.codeSnippet,
      content: validated.data.content,
      createdAtMs: existingSnap?.exists()
        ? toMillis(existingSnap.data()?.createdAt) || now
        : now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudLesson(lessonId: string): Promise<void> {
  const uid = requireVerifiedUid();
  if (!isValidFirestoreId(lessonId)) {
    throw new Error('ID bài giảng không hợp lệ.');
  }
  const path = `users/${uid}/lessons/${lessonId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'lessons', lessonId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =============================================================================
// 3. User Notes CRUD (users/{uid}/notes)
// =============================================================================
export async function listCloudNotes(maxItems = 50): Promise<CloudNoteItem[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/notes`;

  try {
    const q = query(
      collection(db, 'users', uid, 'notes'),
      where('ownerId', '==', uid),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const items: CloudNoteItem[] = snap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        title: String(data.title || 'Ghi chú'),
        content: String(data.content || ''),
        color: (data.color as NoteColor) || 'amber',
        createdAtMs: toMillis(data.createdAt),
        updatedAtMs: toMillis(data.updatedAt),
      };
    });
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudNote(input: {
  noteId?: string;
  title: string;
  content: string;
  color: NoteColor;
}): Promise<CloudNoteItem> {
  const user = auth.currentUser;
  const uid = requireVerifiedUid();
  if (user) {
    await ensureUserProfileDoc(user);
  }

  const validated = validateNoteInput({
    ownerId: uid,
    title: input.title,
    content: input.content,
    color: input.color,
  });
  if (validated.ok === false) {
    throw new Error(validated.error);
  }

  const docId =
    input.noteId && isValidFirestoreId(input.noteId)
      ? input.noteId
      : generateSafeDocId('note');

  const path = `users/${uid}/notes/${docId}`;
  const docRef = doc(db, 'users', uid, 'notes', docId);

  try {
    const existingSnap = input.noteId ? await getDoc(docRef) : null;
    if (existingSnap?.exists()) {
      await updateDoc(docRef, {
        title: validated.data.title,
        content: validated.data.content,
        color: validated.data.color,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        ...validated.data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const now = Date.now();
    return {
      id: docId,
      ownerId: uid,
      title: validated.data.title,
      content: validated.data.content,
      color: validated.data.color,
      createdAtMs: existingSnap?.exists()
        ? toMillis(existingSnap.data()?.createdAt) || now
        : now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudNote(noteId: string): Promise<void> {
  const uid = requireVerifiedUid();
  if (!isValidFirestoreId(noteId)) {
    throw new Error('ID ghi chú không hợp lệ.');
  }
  const path = `users/${uid}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', noteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =============================================================================
// 4. Workspace Settings Sync (users/{uid}/settings/ide)
// =============================================================================
const IDE_SETTINGS_DOC_ID = 'ide';

export async function saveCloudWorkspaceSettings(input: {
  fontSize: number;
  terminalFontSize?: number;
  keySize: KeySize;
  engine: EngineType;
  syntaxTheme?: SyntaxTheme;
  terminalTheme?: TerminalTheme;
  shortcuts?: ShortcutKey[];
}): Promise<void> {
  const user = auth.currentUser;
  const uid = requireVerifiedUid();
  if (user) {
    await ensureUserProfileDoc(user);
  }

  const sanitized = sanitizeWorkspaceSettingsInput({
    ownerId: uid,
    ...input,
  });

  const path = `users/${uid}/settings/${IDE_SETTINGS_DOC_ID}`;
  const docRef = doc(db, 'users', uid, 'settings', IDE_SETTINGS_DOC_ID);

  try {
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      const { ownerId: _ignored, ...mutableFields } = sanitized;
      await updateDoc(docRef, {
        ...mutableFields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCloudWorkspaceSettings(): Promise<CloudWorkspaceSettings | null> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/settings/${IDE_SETTINGS_DOC_ID}`;
  const docRef = doc(db, 'users', uid, 'settings', IDE_SETTINGS_DOC_ID);

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, any>;
    return {
      ownerId: String(data.ownerId || uid),
      fontSize: typeof data.fontSize === 'number' ? data.fontSize : 14,
      terminalFontSize: typeof data.terminalFontSize === 'number' ? data.terminalFontSize : 13,
      keySize: (data.keySize as KeySize) || 'large',
      engine: (data.engine as EngineType) || 'pyodide',
      syntaxTheme: data.syntaxTheme as SyntaxTheme | undefined,
      terminalTheme: data.terminalTheme
        ? normalizeTerminalTheme(data.terminalTheme as Partial<TerminalTheme>)
        : undefined,
      shortcuts: Array.isArray(data.shortcuts) ? (data.shortcuts as ShortcutKey[]) : undefined,
      updatedAtMs: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function syncAllTabsAndSettingsToCloud(params: {
  files: CodeFile[];
  fontSize: number;
  terminalFontSize?: number;
  keySize: KeySize;
  engine: EngineType;
  syntaxTheme?: SyntaxTheme;
  terminalTheme?: TerminalTheme;
  shortcuts?: ShortcutKey[];
}): Promise<{ syncedFilesCount: number }> {
  requireVerifiedUid();
  let syncedFilesCount = 0;
  for (const file of params.files) {
    await saveCloudProject({
      name: file.name,
      content: file.content,
    });
    syncedFilesCount++;
  }
  await saveCloudWorkspaceSettings({
    fontSize: params.fontSize,
    terminalFontSize: params.terminalFontSize,
    keySize: params.keySize,
    engine: params.engine,
    syntaxTheme: params.syntaxTheme,
    terminalTheme: params.terminalTheme,
    shortcuts: params.shortcuts,
  });
  return { syncedFilesCount };
}
