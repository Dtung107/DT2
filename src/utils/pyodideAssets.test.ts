import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PYODIDE_CDN_BASE,
  PYODIDE_CORE_FILENAMES,
  PYPI_WHEEL_PREFIX,
  inferPyodideContentType,
  isCorePyodideAssetUrl,
  isHtmlContentType,
  mapPyodideAssetRequest,
  needsContentTypeRewrite,
  resolveLocalPyodideBaseUrl,
  validatePyodideAssetBytes,
} from './pyodideAssets.ts';

test('resolveLocalPyodideBaseUrl resolves main-thread and worker URLs accurately', () => {
  assert.equal(
    resolveLocalPyodideBaseUrl('https://localhost/?safe_mode=1'),
    'https://localhost/pyodide/'
  );
  assert.equal(
    resolveLocalPyodideBaseUrl('https://localhost/index.html'),
    'https://localhost/pyodide/'
  );
  assert.equal(
    resolveLocalPyodideBaseUrl('http://localhost:3000/'),
    'http://localhost:3000/pyodide/'
  );
  assert.equal(
    resolveLocalPyodideBaseUrl('https://localhost/assets/pyodideWorker-ABC123.js'),
    'https://localhost/pyodide/'
  );
  assert.equal(
    resolveLocalPyodideBaseUrl('http://localhost:3000/src/workers/pyodideWorker.ts'),
    'http://localhost:3000/pyodide/'
  );
  assert.equal(
    resolveLocalPyodideBaseUrl('https://example.github.io/pydroid/assets/pyodideWorker-123.js'),
    'https://example.github.io/pydroid/pyodide/'
  );
  assert.equal(resolveLocalPyodideBaseUrl('blob:https://localhost/1234'), '');
});

test('mapPyodideAssetRequest maps local core assets, CDN core assets, and wheels consistently', () => {
  const localBase = 'https://localhost/pyodide/';

  for (const coreFile of PYODIDE_CORE_FILENAMES) {
    const localReq = mapPyodideAssetRequest(`${localBase}${coreFile}`, localBase);
    assert.ok(localReq);
    assert.equal(localReq.source, 'local');
    assert.equal(localReq.isCore, true);
    assert.equal(localReq.localUrl, `${localBase}${coreFile}`);
    assert.equal(localReq.cacheKeyUrl, `${PYODIDE_CDN_BASE}${coreFile}`);
    assert.equal(isCorePyodideAssetUrl(`${localBase}${coreFile}`, localBase), true);

    const cdnReq = mapPyodideAssetRequest(`${PYODIDE_CDN_BASE}${coreFile}`, localBase);
    assert.ok(cdnReq);
    assert.equal(cdnReq.source, 'cdn');
    assert.equal(cdnReq.isCore, true);
    assert.equal(cdnReq.localUrl, `${localBase}${coreFile}`);
    assert.equal(cdnReq.cacheKeyUrl, `${PYODIDE_CDN_BASE}${coreFile}`);
  }

  const whlViaLocal = mapPyodideAssetRequest(`${localBase}numpy-1.26.4.whl`, localBase);
  assert.ok(whlViaLocal);
  assert.equal(whlViaLocal.isCore, false);
  assert.equal(whlViaLocal.cdnUrl, `${PYODIDE_CDN_BASE}numpy-1.26.4.whl`);
  assert.equal(whlViaLocal.cacheKeyUrl, `${PYODIDE_CDN_BASE}numpy-1.26.4.whl`);

  const pypiWhl = mapPyodideAssetRequest(`${PYPI_WHEEL_PREFIX}ab/cd/pyfiglet-1.0.2-py3-none-any.whl`, localBase);
  assert.ok(pypiWhl);
  assert.equal(pypiWhl.source, 'pypi');
  assert.equal(pypiWhl.isCore, false);
  assert.equal(pypiWhl.localUrl, null);

  assert.equal(mapPyodideAssetRequest('https://example.com/api/data', localBase), null);
});

test('MIME inference and Android WebView Content-Type rewrite checks handle wasm/mjs/json', () => {
  assert.equal(inferPyodideContentType('https://localhost/pyodide/pyodide.asm.wasm'), 'application/wasm');
  assert.equal(
    inferPyodideContentType('https://localhost/pyodide/pyodide.mjs?v=1'),
    'application/javascript; charset=utf-8'
  );
  assert.equal(
    needsContentTypeRewrite('https://localhost/pyodide/pyodide.asm.wasm', 'application/octet-stream'),
    true
  );
  assert.equal(
    needsContentTypeRewrite('https://localhost/pyodide/pyodide.asm.wasm', 'application/wasm'),
    false
  );
  assert.equal(
    needsContentTypeRewrite('https://localhost/pyodide/pyodide.mjs', ''),
    true
  );
  assert.equal(isHtmlContentType('text/html; charset=utf-8'), true);
  assert.equal(isHtmlContentType('application/wasm'), false);
});

test('validatePyodideAssetBytes rejects HTML SPA fallback and validates wasm/zip/json', () => {
  const enc = new TextEncoder();
  const htmlBytes = enc.encode('<!DOCTYPE html><html><body>SPA</body></html>').buffer;

  assert.equal(validatePyodideAssetBytes('pyodide.asm.wasm', htmlBytes), false);
  assert.equal(validatePyodideAssetBytes('python_stdlib.zip', htmlBytes), false);
  assert.equal(validatePyodideAssetBytes('pyodide-lock.json', htmlBytes), false);
  assert.equal(validatePyodideAssetBytes('pyodide.mjs', htmlBytes), false);

  const validWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
  assert.equal(validatePyodideAssetBytes('pyodide.asm.wasm', validWasm), true);

  const validZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]).buffer;
  assert.equal(validatePyodideAssetBytes('python_stdlib.zip', validZip), true);

  const validJson = enc.encode('{"info":{"version":"0.26.4"}}').buffer;
  assert.equal(validatePyodideAssetBytes('pyodide-lock.json', validJson), true);

  const validJs = enc.encode('var loadPyodide = function() {};').buffer;
  assert.equal(validatePyodideAssetBytes('pyodide.js', validJs), true);
});
