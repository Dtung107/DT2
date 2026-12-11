import JSZip from 'jszip';
import { ApkConfig } from '../types';
import { DEFAULT_TERMINAL_THEME, TerminalTheme, normalizeTerminalTheme } from '../types/theme';

function stripPythonCommentsAndStrings(code: string): string {
  // Remove triple-quoted strings, single/double-quoted strings, and # comments
  // while preserving newlines so line-anchored import parsing only inspects real code.
  return code
    .replace(/("""[\s\S]*?"""|'''[\s\S]*?''')/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""')
    .replace(/#[^\n]*/g, '');
}

export function detectRequirements(code: string): string[] {
  // Core Python Android runtime requirements (built by p4a v2024.01.21 / Python 3.11)
  const reqs = new Set<string>(['python3', 'kivy', 'certifi', 'android']);

  // Standard library and toolchain built-in modules that must NEVER be passed to pip
  const stdlib = new Set([
    '__future__', 'abc', 'aifc', 'argparse', 'array', 'ast', 'asynchat', 'asyncio',
    'asyncore', 'atexit', 'audioop', 'base64', 'bdb', 'binascii', 'binhex', 'bisect',
    'builtins', 'bz2', 'calendar', 'cgi', 'cgitb', 'chunk', 'cmath', 'cmd', 'code',
    'codecs', 'codeop', 'collections', 'colorsys', 'compileall', 'concurrent',
    'configparser', 'contextlib', 'contextvars', 'copy', 'copyreg', 'cprofile',
    'crypt', 'csv', 'ctypes', 'curses', 'dataclasses', 'datetime', 'dbm', 'decimal',
    'difflib', 'dis', 'distutils', 'doctest', 'email', 'encodings', 'ensurepip',
    'enum', 'errno', 'faulthandler', 'fcntl', 'filecmp', 'fileinput', 'fnmatch',
    'fractions', 'ftplib', 'functools', 'gc', 'getopt', 'getpass', 'gettext', 'glob',
    'graphlib', 'grp', 'gzip', 'hashlib', 'heapq', 'hmac', 'html', 'http', 'idlelib',
    'imaplib', 'imghdr', 'imp', 'importlib', 'inspect', 'io', 'ipaddress', 'itertools',
    'json', 'keyword', 'lib2to3', 'linecache', 'locale', 'logging', 'lzma', 'mailbox',
    'mailcap', 'marshal', 'math', 'mimetypes', 'mmap', 'modulefinder', 'msilib',
    'msvcrt', 'multiprocessing', 'netrc', 'nis', 'nntplib', 'numbers', 'operator',
    'optparse', 'os', 'ossaudiodev', 'pathlib', 'pdb', 'pickle', 'pickletools',
    'pipes', 'pkg_resources', 'pkgutil', 'platform', 'plistlib', 'poplib', 'posix',
    'posixpath', 'pprint', 'profile', 'pstats', 'pty', 'pwd', 'py_compile', 'pyclbr',
    'pydoc', 'queue', 'quopri', 'random', 're', 'readline', 'reprlib', 'resource',
    'rlcompleter', 'runpy', 'sched', 'secrets', 'select', 'selectors', 'setuptools',
    'shelve', 'shlex', 'shutil', 'signal', 'site', 'smtpd', 'smtplib', 'sndhdr',
    'socket', 'socketserver', 'spwd', 'sqlite3', 'sre_compile', 'sre_constants',
    'sre_parse', 'ssl', 'stat', 'statistics', 'string', 'stringprep', 'struct',
    'subprocess', 'sunau', 'symtable', 'sys', 'sysconfig', 'syslog', 'tabnanny',
    'tarfile', 'telnetlib', 'tempfile', 'termios', 'test', 'textwrap', 'threading',
    'time', 'timeit', 'tkinter', 'token', 'tokenize', 'tomllib', 'trace', 'traceback',
    'tracemalloc', 'ttk', 'tty', 'turtle', 'turtledemo', 'types', 'typing',
    'unicodedata', 'unittest', 'urllib', 'uu', 'uuid', 'venv', 'warnings', 'wave',
    'weakref', 'webbrowser', 'wheel', 'winreg', 'winsound', 'wsgiref', 'xdrlib',
    'xml', 'xmlrpc', 'zipapp', 'zipfile', 'zipimport', 'zlib', 'zoneinfo',
    // Built-in p4a / Kivy core modules
    'kivy', 'android', 'certifi', 'python3', 'sdl2', 'pyjnius',
  ]);

  const aliasMap: Record<string, string> = {
    pil: 'pillow',
    pillow: 'pillow',
    bs4: 'beautifulsoup4',
    beautifulsoup4: 'beautifulsoup4',
    yaml: 'pyyaml',
    pyyaml: 'pyyaml',
    jnius: 'pyjnius',
    pyjnius: 'pyjnius',
    dotenv: 'python-dotenv',
    dateutil: 'python-dateutil',
    crypto: 'pycryptodome',
    cryptodome: 'pycryptodome',
    sklearn: 'scikit-learn',
  };

  const cleanCode = stripPythonCommentsAndStrings(code);
  const lines = cleanCode.split('\n');

  const addPackage = (rawName: string) => {
    const pkg = rawName.trim().split('.')[0].toLowerCase();
    if (!pkg || pkg.startsWith('_')) return;
    const mapped = aliasMap[pkg] || pkg;
    if (!stdlib.has(pkg) && !stdlib.has(mapped)) {
      reqs.add(mapped);
    }
  };

  for (const line of lines) {
    // Match `from pkg.sub import ...` (exclude relative `from .foo import ...`)
    const fromMatch = /^[ \t]*from\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\.[a-zA-Z0-9_]+)*\s+import\b/.exec(line);
    if (fromMatch) {
      addPackage(fromMatch[1]);
      continue;
    }

    // Match `import pkg1, pkg2 as alias, pkg3.sub`
    const importMatch = /^[ \t]*import\s+([^\n;#\\]+)/.exec(line);
    if (importMatch) {
      const parts = importMatch[1].split(',');
      for (const part of parts) {
        const cleaned = part.trim().split(/\s+as\s+/i)[0]?.trim();
        if (cleaned && /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(cleaned)) {
          addPackage(cleaned);
        }
      }
    }
  }

  return Array.from(reqs);
}

export function generateBuildozerSpec(config: ApkConfig, requirements: string[] = []): string {
  const baseReqs = requirements.length > 0
    ? requirements
    : ['python3', 'kivy', 'certifi', 'android'];
  const reqStr = Array.from(new Set(baseReqs)).join(',');
  const permStr = config.permissions.join(',');
  const safePackageName =
    (config.packageName || 'pydroid_app')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^[^a-z]+/, '') || 'pydroid_app';

  return `[app]

# (str) Title of your application
title = ${config.appName}

# (str) Package name
package.name = ${safePackageName}

# (str) Package domain (needed for android/ios packaging)
package.domain = org.pydroid

# (str) Source code where the main.py lives
source.dir = .

# (list) Source files to include (let empty to include all the files)
source.include_exts = py,png,jpg,kv,atlas,json,txt,md,ttf,otf

# (list) Directories to exclude from the APK package
source.exclude_dirs = tests, bin, .venv, venv, .git, .github, __pycache__

# (str) Application versioning
version = ${config.version || '1.0.0'}

# (list) Application requirements
# Core requirements include kivy, pillow, certifi, and android for crash-free startup
requirements = ${reqStr}

# (str) Supported orientation (one of landscape, sensorLandscape, portrait or all)
orientation = ${config.orientation}

# (list) Permissions
android.permissions = ${permStr || 'INTERNET,VIBRATE'}

# (int) Target Android API
android.api = 33

# (int) Minimum API your APK will support.
android.minapi = 21

# (int) Android NDK API to use (matching minapi)
android.ndk_api = 21

# (str) Android NDK version to use
android.ndk = 25b

# (bool) If True, automatically accept SDK license agreements (mandatory for CI / GitHub Actions)
android.accept_sdk_license = True

# (bool) Use --private data storage (True) or --dir public storage (False)
android.private_storage = True

# (list) The Android architectures to build for.
# arm64-v8a is the modern 64-bit standard for Android 9 - 15, preventing 32-bit crashes.
android.archs = arm64-v8a

# (bool) Enable AndroidX support (required by modern Kivy / python-for-android)
android.enable_androidx = True

# (str) Lock python-for-android to stable tested release (Python 3.11 + NDK r25b)
p4a.branch = v2024.01.21

# (bool) enables Android auto backup feature (Android API >=23)
android.allow_backup = True

# (str) Android logcat filters to aid troubleshooting
android.logcat_filters = *:S python:D

[buildozer]

# (int) Log level (0 = error only, 1 = info, 2 = debug with command-line)
log_level = 2

# (int) Display warning if buildozer is run as root (0 = False, 1 = True)
warn_on_root = 0
`;
}

export function generateGitHubWorkflow(appName: string): string {
  const safeArtifactName = appName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'PydroidApp';
  return `name: Build Android APK (Pydroid 3)

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build:
    name: Build Android APK with Buildozer
    runs-on: ubuntu-22.04

    steps:
      - name: 1. Checkout repository
        uses: actions/checkout@v4

      - name: 2. Set up Python 3.10
        uses: actions/setup-python@v5
        with:
          python-version: '3.10'

      - name: 3. Set up Java JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'

      - name: 4. Install Android & Buildozer system dependencies
        run: |
          sudo apt-get update
          sudo apt-get install -y \\
            build-essential ccache git zip unzip patch bzip2 \\
            autoconf automake autopoint gettext libtool libltdl-dev pkg-config \\
            zlib1g-dev libncurses5-dev libncursesw5-dev libtinfo5 \\
            cmake libffi-dev libssl-dev libsqlite3-dev libbz2-dev liblzma-dev \\
            libreadline-dev uuid-dev lld \\
            libsdl2-dev libsdl2-image-dev libsdl2-mixer-dev libsdl2-ttf-dev \\
            libportmidi-dev libswscale-dev libavformat-dev libavcodec-dev \\
            fonts-dejavu-core

      - name: 5. Cache Buildozer & Android SDK/NDK
        uses: actions/cache@v4
        with:
          path: |
            .buildozer
            ~/.buildozer
          key: \${{ runner.os }}-buildozer-\${{ hashFiles('buildozer.spec') }}
          restore-keys: |
            \${{ runner.os }}-buildozer-

      - name: 6. Install Buildozer and Cython
        run: |
          python -m venv "$HOME/.buildozer-venv"
          source "$HOME/.buildozer-venv/bin/activate"
          pip install --upgrade pip "setuptools<70" wheel virtualenv
          pip install "sh<2.0" packaging appdirs colorama jinja2 toml
          pip install cython==0.29.36
          pip install buildozer==1.5.0

      - name: 7. Build APK with Buildozer
        run: |
          source "$HOME/.buildozer-venv/bin/activate"
          # Kiểm tra nhanh cú pháp Python trước khi mất thời gian biên dịch NDK/Kivy
          if ! python3 -m py_compile main.py user_script.py; then
            echo "❌ LỖI CÚ PHÁP PYTHON: Tệp user_script.py hoặc main.py có lỗi cú pháp (SyntaxError)."
            echo "👉 Vui lòng sửa lỗi cú pháp được báo ở trên rồi tải lại mã nguồn lên GitHub."
            exit 1
          fi
          # Bundle Vietnamese-compatible monospace fallback font for Kivy layer
          mkdir -p fonts
          if [ -f /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf ]; then
            cp /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf fonts/TerminalMono.ttf
          fi
          # Clear pre-installed runner Android SDK/NDK paths (e.g. NDK 27/30) so p4a uses NDK r25b cleanly
          unset ANDROID_NDK ANDROID_NDK_HOME ANDROID_NDK_ROOT ANDROID_NDK_LATEST_HOME ANDROID_HOME ANDROID_SDK_ROOT NDK_ROOT
          if ! buildozer -v android debug > /tmp/buildozer.log 2>&1; then
            echo "❌ Buildozer thất bại — Chi tiết lỗi trước phần liệt kê biến môi trường:"
            python3 -c "lines = open('/tmp/buildozer.log', errors='replace').read().splitlines(); cut = next((i for i in range(len(lines) - 1, -1, -1) if '# ENVIRONMENT:' in lines[i]), len(lines)); print('\\n'.join(lines[max(0, cut - 140):cut] + ['--- TRẠNG THÁI CUỐI ---'] + lines[-8:]))"
            exit 1
          fi
          echo "✅ Buildozer hoàn tất thành công!"
          tail -n 30 /tmp/buildozer.log

      - name: 8. Upload Buildozer Error Log (if failed)
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: buildozer-error-log
          path: /tmp/buildozer.log
          retention-days: 7

      - name: 9. Upload APK Artifact
        uses: actions/upload-artifact@v4
        with:
          name: ${safeArtifactName}-debug-apk
          path: bin/*.apk
          retention-days: 14
`;
}

export function generateReadme(appName: string, packageName: string): string {
  return `# 📱 ${appName} - Ứng Dụng Android Python (Pydroid 3)

Dự án này được tạo tự động bởi **Pydroid 3 Web IDE**. Bạn có thể đóng gói thành file cài đặt **\`app-debug.apk\`** trên Android hoàn toàn miễn phí trên đám mây thông qua **GitHub Actions** mà không cần cài đặt Linux hay Buildozer trên máy tính!

---

## ⚠️ CẢNH BÁO CỰC KỲ QUAN TRỌNG VỀ GOOGLE DỊCH (GOOGLE TRANSLATE)
Khi mở trang web GitHub trên điện thoại bằng Google Chrome:
- **BẮT BUỘC TẮT TÍNH NĂNG DỊCH TRANG TỰ ĐỘNG!**
- Nếu Google Chrome tự động dịch trang sang tiếng Việt:
  - Từ khóa \`master\` bị dịch thành \`bậc thầy\` -> **Gây lỗi Docker build exit code 1!**
  - Từ khóa \`uses:\` bị dịch thành \`sử dụng:\` -> **GitHub Actions báo lỗi cú pháp!**
  - File \`buildozer.spec\` bị dịch thành \`[ứng dụng]\`, \`Đúng\` -> **Buildozer không đọc được!**
- **Cách tắt trên điện thoại:** Bấm biểu tượng 3 chấm ⋮ góc phải màn hình Chrome > chọn **Dịch (Translate)** > bấm bánh răng cài đặt > chọn **"Không bao giờ dịch trang web này" (Never translate this site)**.

---

## 🚀 Hướng Dẫn Đóng Gói Thành File APK Trên Điện Thoại (3 Phút)

### Bước 1: Tạo Kho Lưu Trữ (Repository) Trên GitHub
1. Mở trình duyệt trên điện thoại hoặc máy tính, truy cập: [https://github.com/new](https://github.com/new)
2. Đặt tên kho lưu trữ (ví dụ: \`${packageName}\`).
3. Chọn chế độ **Public** (để dùng GitHub Actions miễn phí không giới hạn phút) hoặc **Private**.
4. Bấm **"Create repository"**.

### Bước 2: Tải Toàn Bộ Mã Nguồn Lên GitHub
- Giải nén file \`.zip\` này trên điện thoại của bạn.
- Trên trang GitHub vừa tạo, chọn **"uploading an existing file"** (Tải lên file có sẵn).
- Chọn tất cả các file và thư mục:
  - Thư mục \`.github/workflows/build-apk.yml\`
  - File \`buildozer.spec\`
  - File \`main.py\`
  - File \`user_script.py\`
  - File \`README.md\`
- Bấm **"Commit changes"**.

### Bước 3: Xem Quá Trình Biên Dịch Tự Động
1. Nhấn vào tab **"Actions"** trên thanh menu GitHub của bạn.
2. Bạn sẽ thấy quy trình: **"Build Android APK with Buildozer"** đang tự động chạy (hình vòng tròn vàng xoay).
3. Chờ khoảng 3 - 5 phút (lần đầu có thể mất 6 phút để tải Android NDK).
4. Khi xuất hiện dấu tích xanh lá cây ✅ **thành công**, nhấn vào workflow đó.

### Bước 4: Tải File APK Về Điện Thoại & Cài Đặt
1. Kéo xuống mục **"Artifacts"** ở cuối trang.
2. Bấm vào tệp **\`${appName.replace(/[^a-zA-Z0-9_-]/g, '_')}-debug-apk\`** để tải về máy.
3. Giải nén file zip vừa tải, bạn sẽ có ngay tệp **\`app-debug.apk\`**!
4. Nhấn mở tệp trên điện thoại Android, cho phép "Cài đặt ứng dụng không rõ nguồn gốc" và trải nghiệm ngay! 🎉
`;
}

function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function escapePyDoubleQuoted(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

function sanitizeHexColor6(hex: string | undefined, fallback: string): string {
  const clean = (hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
  }
  return fallback;
}

export interface ApkPackagingOptions {
  terminalTheme?: TerminalTheme;
  terminalFontSize?: number;
}

export async function createApkZipPackage(
  config: ApkConfig,
  pythonCode: string,
  extraRequirements: string[] = [],
  options: ApkPackagingOptions = {}
): Promise<Blob> {
  const zip = new JSZip();
  const termTheme = normalizeTerminalTheme(options.terminalTheme || DEFAULT_TERMINAL_THEME);
  const bgHex = sanitizeHexColor6(termTheme.background, '#0a0d14');
  const fgHex = sanitizeHexColor6(termTheme.foreground, '#f1f5f9');
  const promptHex = sanitizeHexColor6(termTheme.promptColor, '#fbbf24');
  const errorHex = sanitizeHexColor6(termTheme.errorColor, '#fb7185');
  const highlightBgHex = sanitizeHexColor6(termTheme.highlightBg, '#0284c7');
  const initialTermFontSize = Math.min(
    24,
    Math.max(10, Math.round(options.terminalFontSize ?? 14))
  );

  // Auto-detect any imported modules from python code
  const detectedReqs = detectRequirements(pythonCode);
  const combinedReqs = Array.from(new Set([...detectedReqs, ...extraRequirements]));

  // 1. Add .github/workflows/build-apk.yml
  const workflowContent = generateGitHubWorkflow(config.appName);
  zip.file('.github/workflows/build-apk.yml', workflowContent);

  // 2. Add buildozer.spec with verified requirements
  const specContent = generateBuildozerSpec(config, combinedReqs);
  zip.file('buildozer.spec', specContent);

  // 3. Add user_script.py: clean unmodified user source code
  zip.file('user_script.py', pythonCode);

  // 4. Add main.py: Crash-Resistant Android Runner
  const isNativeKivy = pythonCode.includes('from kivy') || pythonCode.includes('import kivy');
  const codeBase64 = toBase64Utf8(pythonCode);
  const safeAppName = escapePyDoubleQuoted(config.appName || 'PydroidApp');
  let finalMainCode = '';

  if (isNativeKivy) {
    // If user wrote their own Kivy app, run user_script.py inside an on-screen crash guard
    finalMainCode = `# -*- coding: utf-8 -*-
"""
Native Kivy App with Crash Guard for Android
Generated by Pydroid 3 Web
"""
import sys, os, traceback, builtins, base64

_FALLBACK_B64 = "${codeBase64}"
script_path = os.path.join(os.path.dirname(__file__), 'user_script.py')
try:
    if os.path.exists(script_path):
        with open(script_path, 'r', encoding='utf-8') as _f:
            _user_code = _f.read()
    else:
        _user_code = base64.b64decode(_FALLBACK_B64).decode('utf-8')
    _ns = {
        '__name__': '__main__',
        '__file__': script_path,
        '__builtins__': builtins.__dict__,
    }
    exec(compile(_user_code, 'user_script.py', 'exec'), _ns)
except Exception as e:
    err_tb = traceback.format_exc()
    print("FATAL ERROR ON ANDROID:", err_tb)
    try:
        import kivy
        from kivy.app import App
        from kivy.metrics import dp, sp
        from kivy.uix.boxlayout import BoxLayout
        from kivy.uix.textinput import TextInput
        from kivy.uix.label import Label
        from kivy.core.window import Window
        from kivy.utils import get_color_from_hex

        Window.clearcolor = get_color_from_hex('#0d1117')
        class CrashGuardApp(App):
            def build(self):
                self.title = "${safeAppName} - Loi Khoi Chay"
                layout = BoxLayout(
                    orientation='vertical',
                    padding=[dp(12), dp(12), dp(12), dp(28)],
                    spacing=dp(10)
                )
                lbl = Label(
                    text="[b][color=ef4444][!] PHAT HIEN LOI KHI MO UNG DUNG[/color][/b]",
                    markup=True,
                    size_hint_y=None,
                    height=dp(44),
                    font_size=sp(16)
                )
                txt = TextInput(
                    text="Ứng dụng gặp lỗi ngoại lệ khi khởi động:\\n\\n" + err_tb,
                    readonly=True,
                    background_color=get_color_from_hex('#161b22'),
                    foreground_color=get_color_from_hex('#fca5a5'),
                    font_size=sp(13),
                    padding=[dp(10), dp(10), dp(10), dp(10)]
                )
                layout.add_widget(lbl)
                layout.add_widget(txt)
                return layout
        CrashGuardApp().run()
    except Exception:
        sys.exit(1)
`;
  } else {
    // Standard Python script: Run in Android Native-Aligned Terminal Emulator with Color Emoji, Monospace, and input() support
    finalMainCode = `# -*- coding: utf-8 -*-
"""
Crash-Resistant Android Terminal Emulator for ${safeAppName}
Generated by Pydroid 3 Web
"""
import os
import re
import sys
import base64
import threading
import queue
import traceback
import builtins

# Force UTF-8 encoding
os.environ['PYTHONIOENCODING'] = 'utf-8'

import kivy
from kivy.app import App
from kivy.clock import Clock, mainthread
from kivy.core.clipboard import Clipboard
from kivy.core.window import Window
from kivy.graphics import Color, RoundedRectangle
from kivy.metrics import dp, sp
from kivy.uix.boxlayout import BoxLayout
from kivy.uix.button import Button
from kivy.uix.label import Label
from kivy.uix.scrollview import ScrollView
from kivy.uix.textinput import TextInput
from kivy.uix.widget import Widget
from kivy.utils import get_color_from_hex, platform

_TERM_BG_HEX = "${bgHex}"
_TERM_FG_HEX = "${fgHex}"
_TERM_PROMPT_HEX = "${promptHex}"
_TERM_ERROR_HEX = "${errorHex}"
_TERM_HIGHLIGHT_HEX = "${highlightBgHex}"
_DEFAULT_FONT_SIZE = ${initialTermFontSize}

Window.clearcolor = get_color_from_hex('#070b14')
Window.softinput_mode = 'below_target'

_FALLBACK_B64 = "${codeBase64}"
_CANCEL_SENTINEL = object()
_ANSI_RE = re.compile(r'\\x1b\\[[0-9;?]*[A-Za-z]')


class _ExecutionCancelled(BaseException):
    pass


def _find_monospace_font():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(base_dir, 'fonts', 'TerminalMono.ttf'),
        '/system/fonts/NotoSansMono-Regular.ttf',
        '/system/fonts/DroidSansMono.ttf',
        '/system/fonts/CutiveMono.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    return 'Roboto'


def _count_output_lines(text):
    if not text:
        return 0
    lines = text.splitlines()
    return sum(1 for ln in lines if ln != '')


def _clean_output_chunk(s):
    if not s:
        return ''
    s = s.replace('\\r\\n', '\\n')
    s = _ANSI_RE.sub('', s)
    return s


class AndroidTerminalApp(App):
    def build(self):
        self.title = "${safeAppName}"
        self.run_id = 0
        self.input_queue = queue.Queue()
        self.output_buffer = ""
        self._buffer_lock = threading.Lock()
        self._flush_scheduled = False
        self._scroll_scheduled = False
        self._native_ui_ready = False
        self._android_listeners = []
        self._status_text = "Đang chuẩn bị..."
        self._status_color = "#94a3b8"
        self.term_font_size = self._load_saved_font_size()
        self._mono_font = _find_monospace_font()

        root = BoxLayout(
            orientation='vertical',
            padding=[dp(10), dp(10), dp(10), dp(22)],
            spacing=dp(8),
        )

        # Header Row 1: App title + status on left, Xoá nhanh + Chạy lại on right
        header = BoxLayout(
            orientation='horizontal',
            size_hint_y=None,
            height=dp(44),
            spacing=dp(6),
        )

        title_box = BoxLayout(orientation='vertical', size_hint_x=1, spacing=dp(1))
        header_title = Label(
            text="[b]${safeAppName}[/b]",
            markup=True,
            font_size=sp(15.5),
            color=get_color_from_hex('#38bdf8'),
            halign='left',
            valign='bottom',
        )
        header_title.bind(size=header_title.setter('text_size'))
        title_box.add_widget(header_title)

        self.status_label = Label(
            text=self._status_text,
            font_size=sp(11.5),
            color=get_color_from_hex(self._status_color),
            halign='left',
            valign='top',
        )
        self.status_label.bind(size=self.status_label.setter('text_size'))
        title_box.add_widget(self.status_label)
        header.add_widget(title_box)

        btn_quick_clear = Button(
            text="Xoá nhanh",
            size_hint_x=None,
            width=dp(84),
            font_size=sp(12),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex('#2a121b'),
            color=get_color_from_hex('#fecdd3'),
        )
        btn_quick_clear.bind(on_release=self.quick_clear_terminal)
        header.add_widget(btn_quick_clear)

        btn_rerun = Button(
            text="Chạy lại",
            size_hint_x=None,
            width=dp(78),
            font_size=sp(12),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex(_TERM_HIGHLIGHT_HEX),
            color=get_color_from_hex('#ffffff'),
        )
        btn_rerun.bind(on_release=self.restart_execution)
        header.add_widget(btn_rerun)
        root.add_widget(header)

        # Header Row 2: Compact font-size controls + Copy
        sub_bar = BoxLayout(
            orientation='horizontal',
            size_hint_y=None,
            height=dp(34),
            spacing=dp(6),
        )
        btn_font_down = Button(
            text="A-",
            size_hint_x=None,
            width=dp(42),
            font_size=sp(12),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex('#141b2d'),
            color=get_color_from_hex('#bae6fd'),
        )
        btn_font_down.bind(on_release=lambda *_: self.adjust_font_size(-1))
        sub_bar.add_widget(btn_font_down)

        self.font_size_label = Label(
            text=f"{self.term_font_size}px",
            size_hint_x=None,
            width=dp(46),
            font_size=sp(12),
            font_name=self._mono_font,
            color=get_color_from_hex('#7dd3fc'),
            halign='center',
            valign='middle',
        )
        self.font_size_label.bind(size=self.font_size_label.setter('text_size'))
        sub_bar.add_widget(self.font_size_label)

        btn_font_up = Button(
            text="A+",
            size_hint_x=None,
            width=dp(42),
            font_size=sp(12),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex('#141b2d'),
            color=get_color_from_hex('#bae6fd'),
        )
        btn_font_up.bind(on_release=lambda *_: self.adjust_font_size(1))
        sub_bar.add_widget(btn_font_up)

        sub_bar.add_widget(Widget(size_hint_x=1))

        btn_copy = Button(
            text="Sao chép",
            size_hint_x=None,
            width=dp(80),
            font_size=sp(12),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex('#141b2d'),
            color=get_color_from_hex('#cbd5e1'),
        )
        btn_copy.bind(on_release=self.copy_output)
        sub_bar.add_widget(btn_copy)
        root.add_widget(sub_bar)

        # Terminal Output Card (top-anchored BoxLayout + bottom spacer prevents vertical centering)
        term_card = BoxLayout(orientation='vertical', size_hint=(1, 1), padding=[dp(2), dp(2), dp(2), dp(2)])
        with term_card.canvas.before:
            Color(*get_color_from_hex(_TERM_BG_HEX))
            self._term_bg = RoundedRectangle(pos=term_card.pos, size=term_card.size, radius=[dp(10)])
        term_card.bind(
            pos=lambda inst, v: setattr(self._term_bg, 'pos', v),
            size=lambda inst, v: setattr(self._term_bg, 'size', v),
        )

        self.scroll_view = ScrollView(
            size_hint=(1, 1),
            do_scroll_x=False,
            do_scroll_y=True,
            bar_width=dp(4),
            bar_color=get_color_from_hex('#38bdf8'),
            bar_inactive_color=get_color_from_hex('#334155'),
        )

        self._term_container = BoxLayout(
            orientation='vertical',
            size_hint_y=None,
            height=dp(200),
        )
        self.terminal_label = Label(
            text="",
            markup=False,
            font_size=sp(self.term_font_size),
            font_name=self._mono_font,
            line_height=1.35,
            color=get_color_from_hex(_TERM_FG_HEX),
            size_hint_y=None,
            halign='left',
            valign='top',
            padding=(dp(14), dp(14)),
        )
        self._term_spacer = Widget(size_hint_y=1)

        def _sync_kivy_term_layout(*_args):
            sv_w = max(self.scroll_view.width, dp(100))
            self.terminal_label.text_size = (sv_w, None)
            lbl_h = max(self.terminal_label.texture_size[1], dp(1))
            self.terminal_label.height = lbl_h
            self._term_container.height = max(lbl_h, self.scroll_view.height)

        self.terminal_label.bind(texture_size=_sync_kivy_term_layout)
        self.scroll_view.bind(width=_sync_kivy_term_layout, height=_sync_kivy_term_layout)

        self._term_container.add_widget(self.terminal_label)
        self._term_container.add_widget(self._term_spacer)
        self.scroll_view.add_widget(self._term_container)
        term_card.add_widget(self.scroll_view)
        root.add_widget(term_card)

        # Interactive input bar matching original Terminal (>>> [ input ] [ Gửi ])
        self.input_bar = BoxLayout(
            orientation='horizontal',
            size_hint_y=None,
            height=dp(48),
            spacing=dp(8),
        )

        prompt_lbl = Label(
            text=">>>",
            size_hint_x=None,
            width=dp(36),
            font_size=sp(15),
            font_name=self._mono_font,
            bold=True,
            color=get_color_from_hex(_TERM_PROMPT_HEX),
            halign='center',
            valign='middle',
        )
        prompt_lbl.bind(size=prompt_lbl.setter('text_size'))
        self.input_bar.add_widget(prompt_lbl)

        self.txt_input = TextInput(
            hint_text="Nhập lệnh hoặc tham số vào đây..",
            multiline=False,
            font_size=sp(14),
            font_name=self._mono_font,
            background_normal='',
            background_active='',
            background_color=get_color_from_hex('#111726'),
            foreground_color=get_color_from_hex(_TERM_FG_HEX),
            hint_text_color=get_color_from_hex('#64748b'),
            cursor_color=get_color_from_hex(_TERM_PROMPT_HEX),
            size_hint_x=1,
            padding=[dp(12), dp(13), dp(12), dp(12)],
        )
        self.txt_input.bind(on_text_validate=self.on_send_input)
        self.input_bar.add_widget(self.txt_input)

        self.btn_send = Button(
            text="Gửi",
            size_hint_x=None,
            width=dp(76),
            font_size=sp(14),
            bold=True,
            background_normal='',
            background_color=get_color_from_hex('#0ea5e9'),
            color=get_color_from_hex('#ffffff'),
        )
        self.btn_send.bind(on_release=self.on_send_input)
        self.input_bar.add_widget(self.btn_send)
        root.add_widget(self.input_bar)

        if platform == 'android':
            Clock.schedule_once(lambda dt: self._setup_android_native_ui(), 0.05)

        Clock.schedule_once(lambda dt: self.start_execution(is_restart=False), 0.28)
        return root

    def _font_pref_path(self):
        try:
            os.makedirs(self.user_data_dir, exist_ok=True)
            return os.path.join(self.user_data_dir, 'terminal_font_size.txt')
        except Exception:
            return None

    def _load_saved_font_size(self):
        p = self._font_pref_path()
        if p and os.path.exists(p):
            try:
                val = int(open(p, 'r', encoding='utf-8').read().strip())
                if 10 <= val <= 24:
                    return val
            except Exception:
                pass
        return _DEFAULT_FONT_SIZE

    def _save_font_size(self, size_val):
        p = self._font_pref_path()
        if p:
            try:
                with open(p, 'w', encoding='utf-8') as f:
                    f.write(str(int(size_val)))
            except Exception:
                pass

    def _setup_android_native_ui(self):
        try:
            from jnius import autoclass, PythonJavaClass, java_method, cast
            from android.runnable import run_on_ui_thread

            app_ref = self

            class _ClickListener(PythonJavaClass):
                __javainterfaces__ = ['android/view/View$OnClickListener']
                __javacontext__ = 'app'

                def __init__(self, cb):
                    super().__init__()
                    self._cb = cb

                @java_method('(Landroid/view/View;)V')
                def onClick(self, v):
                    self._cb()

            class _EditorListener(PythonJavaClass):
                __javainterfaces__ = ['android/widget/TextView$OnEditorActionListener']
                __javacontext__ = 'app'

                def __init__(self, cb):
                    super().__init__()
                    self._cb = cb

                @java_method('(Landroid/widget/TextView;ILandroid/view/KeyEvent;)Z')
                def onEditorAction(self, v, action_id, event):
                    if action_id in (4, 6, 0) or (event is not None and event.getKeyCode() == 66):
                        if event is None or event.getAction() == 0:
                            self._cb()
                        return True
                    return False

            class _UiRunnable(PythonJavaClass):
                __javainterfaces__ = ['java/lang/Runnable']
                __javacontext__ = 'app'

                def __init__(self, cb):
                    super().__init__()
                    self._cb = cb

                @java_method('()V')
                def run(self):
                    self._cb()

            @run_on_ui_thread
            def _build_native():
                try:
                    PythonActivity = autoclass('org.kivy.android.PythonActivity')
                    activity = PythonActivity.mActivity
                    if activity is None:
                        return

                    ColorC = autoclass('android.graphics.Color')
                    JavaString = autoclass('java.lang.String')
                    Typeface = autoclass('android.graphics.Typeface')
                    Gravity = autoclass('android.view.Gravity')
                    GradientDrawable = autoclass('android.graphics.drawable.GradientDrawable')
                    Build_VERSION = autoclass('android.os.Build$VERSION')
                    LinearLayout = autoclass('android.widget.LinearLayout')
                    LinearLP = autoclass('android.widget.LinearLayout$LayoutParams')
                    FrameLP = autoclass('android.widget.FrameLayout$LayoutParams')
                    ScrollViewC = autoclass('android.widget.ScrollView')
                    TextView = autoclass('android.widget.TextView')
                    EditText = autoclass('android.widget.EditText')
                    ButtonC = autoclass('android.widget.Button')
                    ViewC = autoclass('android.view.View')
                    TruncateAt = autoclass('android.text.TextUtils$TruncateAt')

                    def jstr(val):
                        text = "" if val is None else (val if isinstance(val, str) else str(val))
                        return cast('java.lang.CharSequence', JavaString(text))

                    dm = activity.getResources().getDisplayMetrics()
                    density = float(dm.density or 1.0)

                    def dp_px(v):
                        return int(round(v * density))

                    def make_pill_bg(fill_hex, radius_dp, stroke_hex=None, stroke_dp=1):
                        gd = GradientDrawable()
                        gd.setColor(ColorC.parseColor(fill_hex))
                        gd.setCornerRadius(float(dp_px(radius_dp)))
                        if stroke_hex:
                            gd.setStroke(max(1, dp_px(stroke_dp)), ColorC.parseColor(stroke_hex))
                        return gd

                    def style_btn(btn, label, fill_hex, text_hex, stroke_hex=None, pad_x=10, pad_y=6, text_sp=11.5):
                        btn.setText(jstr(label))
                        btn.setAllCaps(False)
                        btn.setSingleLine(True)
                        btn.setTextSize(2, float(text_sp))
                        btn.setTypeface(Typeface.DEFAULT_BOLD)
                        btn.setTextColor(ColorC.parseColor(text_hex))
                        btn.setBackground(make_pill_bg(fill_hex, 8, stroke_hex, 1))
                        btn.setMinWidth(0)
                        btn.setMinimumWidth(0)
                        btn.setMinHeight(dp_px(32))
                        btn.setMinimumHeight(dp_px(32))
                        btn.setPadding(dp_px(pad_x), dp_px(pad_y), dp_px(pad_x), dp_px(pad_y))

                    if Build_VERSION.SDK_INT >= 21:
                        win = activity.getWindow()
                        win.addFlags(-2147483648)
                        win.setStatusBarColor(ColorC.parseColor('#070b14'))
                        win.setNavigationBarColor(ColorC.parseColor('#070b14'))
                        win.setSoftInputMode(16)

                    root_ll = LinearLayout(activity)
                    root_ll.setOrientation(1)
                    root_ll.setFitsSystemWindows(True)
                    root_ll.setClickable(True)
                    root_ll.setBackgroundColor(ColorC.parseColor('#070b14'))
                    root_ll.setPadding(dp_px(10), dp_px(8), dp_px(10), dp_px(10))

                    # Row 1: App Title + Status | Xoá nhanh + Chạy lại
                    header_ll = LinearLayout(activity)
                    header_ll.setOrientation(0)
                    header_ll.setGravity(Gravity.CENTER_VERTICAL)
                    header_lp = LinearLP(-1, -2)
                    header_lp.setMargins(0, 0, 0, dp_px(6))

                    title_col = LinearLayout(activity)
                    title_col.setOrientation(1)
                    title_col_lp = LinearLP(0, -2, 1.0)
                    title_col_lp.setMargins(0, 0, dp_px(8), 0)

                    title_tv = TextView(activity)
                    title_tv.setText(jstr("${safeAppName}"))
                    title_tv.setTextSize(2, 15.5)
                    title_tv.setTypeface(Typeface.DEFAULT_BOLD)
                    title_tv.setTextColor(ColorC.parseColor('#38bdf8'))
                    title_tv.setSingleLine(True)
                    title_tv.setEllipsize(TruncateAt.END)
                    title_col.addView(title_tv)

                    status_tv = TextView(activity)
                    status_tv.setText(jstr(app_ref._status_text))
                    status_tv.setTextSize(2, 11.5)
                    status_tv.setTextColor(ColorC.parseColor(app_ref._status_color))
                    status_tv.setSingleLine(True)
                    status_tv.setEllipsize(TruncateAt.END)
                    title_col.addView(status_tv)
                    header_ll.addView(title_col, title_col_lp)

                    btn_clear = ButtonC(activity)
                    style_btn(btn_clear, "Xoá nhanh", "#2a121b", "#fecdd3", "#9f1239", pad_x=10, pad_y=5, text_sp=11.5)
                    clear_lp = LinearLP(-2, -2)
                    clear_lp.setMargins(0, 0, dp_px(6), 0)
                    l_clear = _ClickListener(lambda: app_ref.quick_clear_terminal())
                    app_ref._android_listeners.append(l_clear)
                    btn_clear.setOnClickListener(l_clear)
                    header_ll.addView(btn_clear, clear_lp)

                    btn_rerun = ButtonC(activity)
                    style_btn(btn_rerun, "Chạy lại", _TERM_HIGHLIGHT_HEX, "#ffffff", None, pad_x=12, pad_y=5, text_sp=11.5)
                    l_rerun = _ClickListener(lambda: app_ref.restart_execution())
                    app_ref._android_listeners.append(l_rerun)
                    btn_rerun.setOnClickListener(l_rerun)
                    header_ll.addView(btn_rerun, LinearLP(-2, -2))

                    root_ll.addView(header_ll, header_lp)

                    # Row 2: Compact font size utility + Sao chép
                    sub_ll = LinearLayout(activity)
                    sub_ll.setOrientation(0)
                    sub_ll.setGravity(Gravity.CENTER_VERTICAL)
                    sub_lp = LinearLP(-1, -2)
                    sub_lp.setMargins(0, 0, 0, dp_px(8))

                    btn_down = ButtonC(activity)
                    style_btn(btn_down, "A-", "#141b2d", "#bae6fd", "#334155", pad_x=10, pad_y=4, text_sp=11.5)
                    l_down = _ClickListener(lambda: app_ref.adjust_font_size(-1))
                    app_ref._android_listeners.append(l_down)
                    btn_down.setOnClickListener(l_down)
                    sub_ll.addView(btn_down, LinearLP(-2, -2))

                    font_tv = TextView(activity)
                    font_tv.setText(jstr(f"{app_ref.term_font_size}px"))
                    font_tv.setTextSize(2, 11.5)
                    font_tv.setTypeface(Typeface.MONOSPACE)
                    font_tv.setTextColor(ColorC.parseColor('#7dd3fc'))
                    font_tv.setGravity(Gravity.CENTER)
                    font_tv.setPadding(dp_px(8), 0, dp_px(8), 0)
                    sub_ll.addView(font_tv, LinearLP(-2, -2))

                    btn_up = ButtonC(activity)
                    style_btn(btn_up, "A+", "#141b2d", "#bae6fd", "#334155", pad_x=10, pad_y=4, text_sp=11.5)
                    l_up = _ClickListener(lambda: app_ref.adjust_font_size(1))
                    app_ref._android_listeners.append(l_up)
                    btn_up.setOnClickListener(l_up)
                    sub_ll.addView(btn_up, LinearLP(-2, -2))

                    spacer = ViewC(activity)
                    sub_ll.addView(spacer, LinearLP(0, 1, 1.0))

                    btn_copy = ButtonC(activity)
                    style_btn(btn_copy, "Sao chép", "#141b2d", "#cbd5e1", "#334155", pad_x=11, pad_y=4, text_sp=11.5)
                    l_copy = _ClickListener(lambda: app_ref.copy_output())
                    app_ref._android_listeners.append(l_copy)
                    btn_copy.setOnClickListener(l_copy)
                    sub_ll.addView(btn_copy, LinearLP(-2, -2))

                    root_ll.addView(sub_ll, sub_lp)

                    # Terminal Output Card (top-left aligned monospace + full Android color emoji support)
                    term_box = LinearLayout(activity)
                    term_box.setOrientation(1)
                    term_box.setBackground(make_pill_bg(_TERM_BG_HEX, 10, '#1e293b', 1))
                    term_box_lp = LinearLP(-1, 0, 1.0)

                    scroll_v = ScrollViewC(activity)
                    scroll_v.setFillViewport(True)
                    scroll_v.setVerticalScrollBarEnabled(True)

                    term_tv = TextView(activity)
                    term_tv.setTypeface(Typeface.MONOSPACE)
                    term_tv.setTextSize(2, float(app_ref.term_font_size))
                    term_tv.setTextColor(ColorC.parseColor(_TERM_FG_HEX))
                    term_tv.setGravity(Gravity.TOP | Gravity.LEFT)
                    term_tv.setIncludeFontPadding(False)
                    term_tv.setLineSpacing(0.0, 1.35)
                    term_tv.setPadding(dp_px(14), dp_px(14), dp_px(14), dp_px(14))
                    term_tv.setTextIsSelectable(True)
                    with app_ref._buffer_lock:
                        term_tv.setText(jstr(app_ref.output_buffer))

                    scroll_v.addView(term_tv, FrameLP(-1, -2))
                    term_box.addView(scroll_v, LinearLP(-1, -1))
                    root_ll.addView(term_box, term_box_lp)

                    # Bottom Input Bar matching original Terminal: >>> [ input ] [ Gửi ]
                    input_ll = LinearLayout(activity)
                    input_ll.setOrientation(0)
                    input_ll.setGravity(Gravity.CENTER_VERTICAL)
                    input_lp = LinearLP(-1, -2)
                    input_lp.setMargins(0, dp_px(8), 0, 0)

                    prompt_tv = TextView(activity)
                    prompt_tv.setText(jstr(">>>"))
                    prompt_tv.setTextSize(2, 15.0)
                    prompt_tv.setTypeface(Typeface.create(Typeface.MONOSPACE, 1))
                    prompt_tv.setTextColor(ColorC.parseColor(_TERM_PROMPT_HEX))
                    prompt_lp = LinearLP(-2, -2)
                    prompt_lp.setMargins(0, 0, dp_px(8), 0)
                    input_ll.addView(prompt_tv, prompt_lp)

                    edit_txt = EditText(activity)
                    edit_txt.setHint(jstr("Nhập lệnh hoặc tham số vào đây.."))
                    edit_txt.setInputType(1)
                    edit_txt.setSingleLine(True)
                    edit_txt.setImeOptions(4)
                    edit_txt.setTextSize(2, 13.5)
                    edit_txt.setTypeface(Typeface.MONOSPACE)
                    edit_txt.setTextColor(ColorC.parseColor(_TERM_FG_HEX))
                    edit_txt.setHintTextColor(ColorC.parseColor('#64748b'))
                    edit_txt.setGravity(Gravity.CENTER_VERTICAL | Gravity.LEFT)
                    edit_txt.setBackground(make_pill_bg('#111726', 10, _TERM_PROMPT_HEX, 1.5))
                    edit_txt.setPadding(dp_px(12), dp_px(10), dp_px(12), dp_px(10))
                    l_editor = _EditorListener(lambda: app_ref._submit_android_input())
                    app_ref._android_listeners.append(l_editor)
                    edit_txt.setOnEditorActionListener(l_editor)
                    edit_lp = LinearLP(0, -2, 1.0)
                    input_ll.addView(edit_txt, edit_lp)

                    btn_send = ButtonC(activity)
                    style_btn(btn_send, "Gửi", "#0ea5e9", "#ffffff", None, pad_x=16, pad_y=10, text_sp=13.5)
                    send_lp = LinearLP(-2, -2)
                    send_lp.setMargins(dp_px(8), 0, 0, 0)
                    l_send = _ClickListener(lambda: app_ref._submit_android_input())
                    app_ref._android_listeners.append(l_send)
                    btn_send.setOnClickListener(l_send)
                    input_ll.addView(btn_send, send_lp)

                    root_ll.addView(input_ll, input_lp)

                    activity.addContentView(root_ll, FrameLP(-1, -1))

                    app_ref._android_status_tv = status_tv
                    app_ref._android_font_tv = font_tv
                    app_ref._android_scroll = scroll_v
                    app_ref._android_tv = term_tv
                    app_ref._android_input = edit_txt
                    app_ref._android_Color = ColorC
                    app_ref._android_jstr = jstr
                    app_ref._android_scroll_runnable = _UiRunnable(
                        lambda: scroll_v.scrollTo(0, max(0, term_tv.getHeight() - scroll_v.getHeight()))
                    )
                    app_ref._android_listeners.append(app_ref._android_scroll_runnable)
                    app_ref._native_ui_ready = True
                except Exception as inner_err:
                    try:
                        sys.__stderr__.write(f"Native Android UI fallback to Kivy: {inner_err}\\n")
                    except Exception:
                        pass

            _build_native()
        except Exception as outer_err:
            try:
                sys.__stderr__.write(f"Pyjnius unavailable, using Kivy UI: {outer_err}\\n")
            except Exception:
                pass

    def _submit_android_input(self):
        if not self._native_ui_ready:
            return
        try:
            val = str(self._android_input.getText().toString())
            self._android_input.setText(self._android_jstr(""))
            self.append_text(val + "\\n", self.run_id)
            self.input_queue.put(val)
        except Exception:
            pass

    @mainthread
    def _update_kivy_status(self, text, color_hex):
        self.status_label.text = text
        self.status_label.color = get_color_from_hex(color_hex)

    def set_status(self, text, color_hex, run_id=None):
        if run_id is not None and run_id != self.run_id:
            return
        self._status_text = text
        self._status_color = color_hex
        self._update_kivy_status(text, color_hex)
        if self._native_ui_ready:
            try:
                from android.runnable import run_on_ui_thread

                @run_on_ui_thread
                def _upd():
                    try:
                        self._android_status_tv.setText(self._android_jstr(text))
                        self._android_status_tv.setTextColor(self._android_Color.parseColor(color_hex))
                    except Exception:
                        pass

                _upd()
            except Exception:
                pass

    def _scroll_to_bottom(self, dt=None):
        self._scroll_scheduled = False
        if self._term_container.height > self.scroll_view.height:
            self.scroll_view.scroll_y = 0

    @mainthread
    def _update_kivy_terminal(self, text_snapshot, reset_scroll=False):
        self.terminal_label.text = text_snapshot
        if reset_scroll:
            self.txt_input.text = ""
            self.scroll_view.scroll_y = 1
        elif not self._scroll_scheduled:
            self._scroll_scheduled = True
            Clock.schedule_once(self._scroll_to_bottom, 0.02)

    def _flush_ui(self, dt=None):
        self._flush_scheduled = False
        with self._buffer_lock:
            text_snapshot = self.output_buffer

        # Update Kivy fallback label strictly on Kivy main thread
        self._update_kivy_terminal(text_snapshot)

        # Update Native Android TextView (supports Color Emoji & system Monospace)
        if self._native_ui_ready:
            try:
                from android.runnable import run_on_ui_thread

                @run_on_ui_thread
                def _apply_tv():
                    try:
                        self._android_tv.setText(self._android_jstr(text_snapshot))
                        self._android_scroll.post(self._android_scroll_runnable)
                    except Exception:
                        pass

                _apply_tv()
            except Exception:
                pass

    def append_text(self, text, run_id=None):
        if run_id is not None and run_id != self.run_id:
            return
        cleaned = _clean_output_chunk(text)
        if not cleaned:
            return
        with self._buffer_lock:
            self.output_buffer += cleaned
            if len(self.output_buffer) > 30000:
                self.output_buffer = "... (đã rút gọn log cũ) ...\\n" + self.output_buffer[-25000:]
            need_schedule = not self._flush_scheduled
            self._flush_scheduled = True
        if need_schedule:
            Clock.schedule_once(self._flush_ui, 0.025)

    def adjust_font_size(self, delta):
        next_size = min(24, max(10, int(self.term_font_size) + int(delta)))
        if next_size == self.term_font_size:
            return
        self.term_font_size = next_size
        self._save_font_size(next_size)

        @mainthread
        def _upd_kivy_font():
            self.terminal_label.font_size = sp(next_size)
            self.font_size_label.text = f"{next_size}px"

        _upd_kivy_font()

        if self._native_ui_ready:
            try:
                from android.runnable import run_on_ui_thread

                @run_on_ui_thread
                def _upd_android_font():
                    try:
                        self._android_tv.setTextSize(2, float(next_size))
                        self._android_font_tv.setText(self._android_jstr(f"{next_size}px"))
                    except Exception:
                        pass

                _upd_android_font()
            except Exception:
                pass

    def quick_clear_terminal(self, instance=None):
        with self._buffer_lock:
            self.output_buffer = ""
        self._update_kivy_terminal("", reset_scroll=True)
        if self._native_ui_ready:
            try:
                from android.runnable import run_on_ui_thread

                @run_on_ui_thread
                def _clear_native():
                    try:
                        self._android_tv.setText(self._android_jstr(""))
                        self._android_input.setText(self._android_jstr(""))
                        self._android_scroll.scrollTo(0, 0)
                    except Exception:
                        pass

                _clear_native()
            except Exception:
                pass
        self.set_status("Đã xoá màn hình", "#94a3b8")

    def copy_output(self, instance=None):
        try:
            with self._buffer_lock:
                snapshot = self.output_buffer or ""
            Clipboard.copy(snapshot)
            self.set_status("Đã sao chép kết quả!", "#34d399")
        except Exception:
            pass

    def on_send_input(self, instance=None):
        val = self.txt_input.text
        self.txt_input.text = ""
        self.append_text(val + "\\n", self.run_id)
        self.input_queue.put(val)

    def _make_custom_input(self, run_id, my_queue):
        def custom_input(prompt=""):
            if run_id != self.run_id:
                raise _ExecutionCancelled()
            p_str = str(prompt) if prompt is not None else ""
            if p_str:
                self.append_text(p_str, run_id)
            self.set_status("Đang chờ nhập dữ liệu...", _TERM_PROMPT_HEX, run_id)
            val = my_queue.get()
            if val is _CANCEL_SENTINEL or run_id != self.run_id:
                raise _ExecutionCancelled()
            self.set_status("Đang chạy...", "#38bdf8", run_id)
            return val
        return custom_input

    def start_execution(self, is_restart=False):
        old_queue = self.input_queue
        self.run_id += 1
        my_run_id = self.run_id
        my_queue = queue.Queue()
        self.input_queue = my_queue
        try:
            old_queue.put_nowait(_CANCEL_SENTINEL)
        except Exception:
            pass

        with self._buffer_lock:
            self.output_buffer = ""
        self._update_kivy_terminal("", reset_scroll=True)
        if self._native_ui_ready:
            try:
                from android.runnable import run_on_ui_thread

                @run_on_ui_thread
                def _reset_native_tv():
                    try:
                        self._android_tv.setText(self._android_jstr(""))
                        self._android_scroll.scrollTo(0, 0)
                    except Exception:
                        pass

                _reset_native_tv()
            except Exception:
                pass
        self.set_status("Đang chạy...", "#38bdf8", my_run_id)

        class OutputRedirector:
            encoding = 'utf-8'
            def __init__(self, write_fn):
                self.write_fn = write_fn
            def write(self, s):
                if isinstance(s, bytes):
                    s = s.decode('utf-8', 'replace')
                if s:
                    self.write_fn(str(s), my_run_id)
                return len(s) if s else 0
            def writelines(self, lines):
                for line in lines:
                    self.write(line)
            def flush(self):
                pass
            def isatty(self):
                return True

        def worker():
            sys.stdout = OutputRedirector(self.append_text)
            sys.stderr = OutputRedirector(self.append_text)
            builtins.input = self._make_custom_input(my_run_id, my_queue)

            script_path = os.path.join(os.path.dirname(__file__), 'user_script.py')
            try:
                if os.path.exists(script_path):
                    with open(script_path, 'r', encoding='utf-8') as f:
                        code_content = f.read()
                else:
                    code_content = base64.b64decode(_FALLBACK_B64).decode('utf-8')

                ns = {
                    '__name__': '__main__',
                    '__file__': script_path,
                    '__builtins__': builtins.__dict__,
                }
                compiled = compile(code_content, 'user_script.py', 'exec')
                exec(compiled, ns)
                if my_run_id == self.run_id:
                    with self._buffer_lock:
                        lines = _count_output_lines(self.output_buffer)
                    self.set_status(f"Hoàn tất · {lines} dòng xuất", "#34d399", my_run_id)
            except _ExecutionCancelled:
                pass
            except SystemExit as se:
                if my_run_id == self.run_id:
                    with self._buffer_lock:
                        lines = _count_output_lines(self.output_buffer)
                    if se.code not in (None, 0):
                        self.append_text(f"\\n[ Kết thúc với mã: {se.code} ]\\n", my_run_id)
                    self.set_status(f"Hoàn tất · {lines} dòng xuất", "#34d399", my_run_id)
            except Exception:
                if my_run_id == self.run_id:
                    tb = traceback.format_exc()
                    self.append_text("\\n[!] LỖI THỰC THI TRÊN ANDROID:\\n" + tb + "\\n", my_run_id)
                    self.set_status("Gặp lỗi thực thi", _TERM_ERROR_HEX, my_run_id)

        threading.Thread(target=worker, daemon=True).start()

    def restart_execution(self, instance=None):
        self.start_execution(is_restart=True)


if __name__ == '__main__':
    try:
        AndroidTerminalApp().run()
    except Exception:
        import traceback
        traceback.print_exc()
`;
  }

  zip.file('main.py', finalMainCode);

  // 5. Add README.md
  const readmeContent = generateReadme(config.appName, config.packageName);
  zip.file('README.md', readmeContent);

  // 6. Add .gitignore
  zip.file('.gitignore', `.buildozer/
bin/
*.pyc
__pycache__/
`);

  return await zip.generateAsync({ type: 'blob' });
}
