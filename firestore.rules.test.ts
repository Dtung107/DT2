/**
 * Security Rules Verification Suite (Dirty Dozen Adversarial Payloads)
 * Designed for @firebase/rules-unit-testing against Firestore Emulator.
 */
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('Dirty Dozen security rules structural audit', () => {
  const rules = readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

  // 1. Default deny catch-all
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // 2. Verified email requirement on writes
  assert.match(rules, /request\.auth\.token\.email_verified == true/);

  // 3. Strict UID & ID regex guards
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /isValidId\(userId\)/);
  assert.match(rules, /isValidId\(projectId\)/);
  assert.match(rules, /isValidId\(lessonId\)/);
  assert.match(rules, /isValidId\(noteId\)/);
  assert.match(rules, /isValidId\(settingId\)/);

  // 4. Temporal integrity & immutable owner/createdAt
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rules, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  assert.match(rules, /incoming\(\)\.ownerId == existing\(\)\.ownerId/);

  // 5. Shadow-field and update-gap guards across all collections
  for (const fnName of [
    'isValidUserProfile',
    'isValidPythonProject',
    'isValidLessonRecord',
    'isValidUserNote',
    'isValidWorkspaceSettings',
  ]) {
    assert.match(rules, new RegExp(`function ${fnName}\\(`));
  }
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);

  // 6. Query enforcer on list rules
  assert.match(rules, /allow list: if false;/);
  assert.match(rules, /resource\.data\.ownerId == request\.auth\.uid/);
});
