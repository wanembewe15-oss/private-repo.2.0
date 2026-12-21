export interface AdminPolicyEnv {
  adminEmails?: string;
  adminUids?: string;
}

export function evaluateAdminAccess(
  identity: { uid?: string; email?: string },
  env: AdminPolicyEnv,
  bootstrapUid: string | null
): { allowed: boolean; nextBootstrapUid: string | null; reason: string } {
  const uid = (identity.uid || '').trim();
  const email = (identity.email || '').trim().toLowerCase();
  if (!uid) return { allowed: false, nextBootstrapUid: bootstrapUid, reason: 'Missing verified user UID.' };

  const allowEmails = (env.adminEmails || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const allowUids = (env.adminUids || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (allowEmails.length > 0 || allowUids.length > 0) {
    const ok = (email && allowEmails.includes(email)) || allowUids.includes(uid);
    return {
      allowed: ok,
      nextBootstrapUid: bootstrapUid,
      reason: ok ? 'Verified against ADMIN_EMAILS / ADMIN_UIDS allowlist.' : 'Signed-in account is not in ADMIN_EMAILS or ADMIN_UIDS.',
    };
  }
  if (!bootstrapUid || bootstrapUid === uid) {
    return { allowed: true, nextBootstrapUid: uid, reason: 'Owner session bootstrapped (set ADMIN_EMAILS in Render to lock permanently).' };
  }
  return { allowed: false, nextBootstrapUid: bootstrapUid, reason: 'Admin session already claimed by primary owner account.' };
}
