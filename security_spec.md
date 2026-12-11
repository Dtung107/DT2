# Security Specification — Pydroid 3 Web (Firebase Cloud Storage & Auth)

## 1. Data Invariants

1. **Strict UID Isolation (Multi-Tenancy)**:
   - Every user document (`/users/{userId}`) and all subcollections (`/users/{userId}/projects/{projectId}`, `/users/{userId}/lessons/{lessonId}`, `/users/{userId}/notes/{noteId}`, `/users/{userId}/settings/{settingId}`) MUST belong strictly to `request.auth.uid == userId`.
   - Subcollection documents MUST also carry `ownerId == userId == request.auth.uid` on creation and preserve `ownerId` immutably on update.
2. **Verified Email Requirement**:
   - All authenticated reads of private user PII and all Firestore writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Parent Ownership Existence Gate ("Master Gate")**:
   - Subcollection writes under `/users/{userId}/...` verify parent user profile existence (`exists(/databases/$(database)/documents/users/$(userId))`) or atomic batch creation (`existsAfter(/databases/$(database)/documents/users/$(userId))`).
4. **Immutable Ownership & Creation Timestamps**:
   - `uid` (on UserProfile), `ownerId` (on subcollections), and `createdAt` MUST remain identical across all updates (`incoming().createdAt == existing().createdAt`).
   - `createdAt` on create and `updatedAt` on create/update MUST equal `request.time`.
5. **Strict Schema & Bounds Enforcement**:
   - All document IDs (`userId`, `projectId`, `lessonId`, `noteId`, `settingId`) MUST satisfy `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
   - Every string and array field MUST enforce strict `.size()` bounds; unknown/ghost fields MUST be rejected via `keys().hasAll(...)`, `keys().hasOnly(...)`, and `diff(existing()).affectedKeys().hasOnly(...)`.
   - `PythonProject.name` MUST end with `.py` and contain no path separators.

---

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Cross-Tenant Read/Write Hijack (`uid` Mismatch)**:
   - Target: `/users/victim_uid/projects/proj_1` by `attacker_uid`.
   - Payload: `{ ownerId: "attacker_uid", name: "hack.py", content: "print(1)", createdAt: request.time, updatedAt: request.time }`
   - Expected: `PERMISSION_DENIED` (path `userId != request.auth.uid`).
2. **OwnerId Spoofing Inside Own Subcollection**:
   - Target: `/users/attacker_uid/projects/proj_1` by `attacker_uid`.
   - Payload: `{ ownerId: "victim_uid", name: "spoof.py", content: "print(1)", createdAt: request.time, updatedAt: request.time }`
   - Expected: `PERMISSION_DENIED` (`ownerId != request.auth.uid`).
3. **Unverified Email Write**:
   - Target: `/users/user_1/notes/note_1` with `request.auth.token.email_verified == false`.
   - Payload: `{ ownerId: "user_1", title: "Note", content: "hi", color: "amber", createdAt: request.time, updatedAt: request.time }`
   - Expected: `PERMISSION_DENIED` (`email_verified != true`).
4. **Shadow / Ghost Field Injection (Privilege Escalation)**:
   - Target: `/users/user_1` create/update by `user_1`.
   - Payload: `{ uid: "user_1", email: "u@example.com", displayName: "U", authProvider: "password", isAdmin: true, role: "admin", createdAt: request.time, updatedAt: request.time }`
   - Expected: `PERMISSION_DENIED` (`keys().hasOnly(...)` / `affectedKeys().hasOnly(...)` rejects `isAdmin`, `role`).
5. **Path Variable Poisoning (Oversized / Invalid Document ID)**:
   - Target: `/users/user_1/projects/invalid/..id$123` or 300-char ID.
   - Payload: valid `PythonProject`.
   - Expected: `PERMISSION_DENIED` (`isValidId(projectId)` fails).
6. **Temporal Integrity Tampering (Forged `createdAt` / `updatedAt`)**:
   - Target: `/users/user_1/lessons/lesson_1` create by `user_1`.
   - Payload: `{ ownerId: "user_1", title: "L1", source: "explain", content: "...", createdAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z" }`
   - Expected: `PERMISSION_DENIED` (`createdAt != request.time`).
7. **Immortal Field Mutation (`createdAt` or `ownerId` modified on update)**:
   - Target: `/users/user_1/notes/note_1` update by `user_1`.
   - Payload: updating `title` and changing `createdAt` or `ownerId`.
   - Expected: `PERMISSION_DENIED` (`affectedKeys().hasOnly(...)` and equality check reject mutation).
8. **Value Poisoning / Denial of Wallet (Oversized String > Max Bound)**:
   - Target: `/users/user_1/projects/proj_1` create by `user_1`.
   - Payload: `content` with 950,000 characters (`> 400000` limit) or `name` with 500 characters (`> 120` limit).
   - Expected: `PERMISSION_DENIED` (`.size()` check fails).
9. **Invalid Filename Injection (`PythonProject.name` without `.py` or with `/`)**:
   - Target: `/users/user_1/projects/proj_1` create by `user_1`.
   - Payload: `{ ownerId: "user_1", name: "../etc/passwd", content: "x", createdAt: request.time, updatedAt: request.time }`
   - Expected: `PERMISSION_DENIED` (filename regex fails).
10. **Invalid Enum Injection (`LessonRecord.source` or `UserNote.color`)**:
    - Target: `/users/user_1/lessons/lesson_1` create by `user_1`.
    - Payload: `{ ownerId: "user_1", title: "L", source: "admin_override", content: "Body", createdAt: request.time, updatedAt: request.time }`
    - Expected: `PERMISSION_DENIED` (`source in [...]` fails).
11. **Unbounded Array Exhaustion (`WorkspaceSettings.shortcuts`)**:
    - Target: `/users/user_1/settings/ide` create/update by `user_1`.
    - Payload: `shortcuts` array with 150 items (`> 100` max) or non-map element at index 0.
    - Expected: `PERMISSION_DENIED` (`shortcuts.size() <= 100` / type guard fails).
12. **Blanket List / Cross-User Query Scraping**:
    - Target: `list` on `/users`, `/users/victim_uid/projects`, `/users/victim_uid/lessons`, or `/users/victim_uid/notes` by `attacker_uid`.
    - Expected: `PERMISSION_DENIED` (owner-bound list rule rejects non-owner).
