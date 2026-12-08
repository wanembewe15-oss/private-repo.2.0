# Firestore Security Specification (Vektor)

## 1. Data Invariants
1. Every document under `/users/{userId}/...` belongs strictly to `{userId}` (`request.auth.uid == userId`), verified via both path ownership and `data.uid == request.auth.uid`.
2. Authenticated writes require `request.auth != null && request.auth.token.email_verified == true`.
3. User profile role is immutable (`role == 'trader'`) and self-escalation via extra/ghost fields (`isAdmin`, `permissions`, `privateKey`) is strictly rejected via `keys().hasOnly(...)`.
4. PII (`email`) is isolated in `/users/{userId}/private/info` and readable/writable only by the verified owner.
5. `users/{userId}/settings/preferences` enforces strict schema types, size limits on maps/strings, and server-validated `createdAt == request.time` / `updatedAt == request.time`. Private keys are never allowed in keys or stored.
6. `users/{userId}/executions/{executionId}` enforces terminal state locking: once `status` reaches `'confirmed'` or `'failed'`, it cannot be mutated back to `'waiting'` or changed to another mode/txHash; `uid`, `id`, and `createdAt` are immutable.
7. `users/{userId}/scanAudits/{auditId}` is append-only (`create`, `get`, `list`, `delete` by owner; no client-side `update` tampering).
8. `allow list` on `/users/{userId}/executions` and `/users/{userId}/scanAudits` is strictly bound by the parent path wildcard (`isOwner(userId)`, requiring verified email and `{userId} == request.auth.uid`), while document creation enforces `data.uid == request.auth.uid`.

## 2. Dirty Dozen Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/uid1/settings/preferences` (`request.auth == null`).
2. Unverified email write (`request.auth.token.email_verified == false`).
3. Cross-user get/list on `/users/otherUid/executions/exec1`.
4. Shadow/ghost field injection (`{ ...validPrefs, isAdmin: true }`).
5. UID spoofing (`{ ...validExec, uid: 'victimUid' }` under attacker's path).
6. Role escalation on profile create (`{ ...validProfile, role: 'admin' }`).
7. ID poisoning (`executionId` > 128 chars or containing `../$`).
8. Timestamp spoofing (`createdAt` set to a client date instead of `request.time`).
9. Terminal state mutation (updating an execution with `status: 'confirmed'` back to `'waiting'`).
10. Oversized detail/string Denial-of-Wallet payload (`detail` > 512 chars).
11. Unbounded map/object injection in `simExecutorAddresses` (> 20 keys).
12. Direct write to an unmapped collection (`/globalSecrets/doc1`).
