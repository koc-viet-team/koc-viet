// Creates a replacement admin account and moves the old admin's notifications to it.
// History columns (audit_log.actor, reviewed_by, assigned_by, lead_activities.actor_id)
// intentionally keep pointing at the old admin so the audit trail stays truthful.
// Push subscriptions are not moved: they are bound to the browsers that registered them.
// The old admin is left untouched; locking it is a separate, later step.
import { hashPassword, validatePassword } from './password.js';

export const ADMIN_PASSWORD_MIN_LENGTH = 14;
// Names the seed backfill uses to recognise demo accounts; a real admin must not reuse them.
const RESERVED_DEMO_NAMES = new Set(['admin netviet', 'cocoon', 'nguyễn thu hà']);

interface Statement {
  bind(...values: unknown[]): Statement;
  first(): Promise<Record<string, unknown> | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface ReplaceAdminDb {
  prepare(sql: string): Statement;
  transaction<T>(work: (db: ReplaceAdminDb) => Promise<T>): Promise<T>;
}

export interface ReplaceAdminInput {
  oldAdminEmail: string;
  newAdminEmail: string;
  newAdminName: string;
  newAdminPassword: string;
  apply: boolean;
}

export interface ReplaceAdminResult {
  applied: boolean;
  oldAdminId: string;
  newAdminId: string;
  newAdminCreated: boolean;
  notificationsMoved: number;
}

class DryRunRollback extends Error {
  constructor(readonly result: ReplaceAdminResult) { super('dry run'); }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateReplaceAdminInput(input: ReplaceAdminInput): string[] {
  const errors: string[] = [];
  const oldEmail = input.oldAdminEmail.trim().toLowerCase();
  const newEmail = input.newAdminEmail.trim().toLowerCase();
  const name = input.newAdminName.trim();
  if (!EMAIL_PATTERN.test(oldEmail)) errors.push('OLD_ADMIN_EMAIL không hợp lệ');
  if (!EMAIL_PATTERN.test(newEmail)) errors.push('NEW_ADMIN_EMAIL không hợp lệ');
  if (oldEmail && oldEmail === newEmail) errors.push('Email admin mới phải khác email admin cũ');
  if (!name) errors.push('NEW_ADMIN_NAME không được để trống');
  if (RESERVED_DEMO_NAMES.has(name.toLowerCase())) errors.push('NEW_ADMIN_NAME trùng tên tài khoản demo');
  const passwordError = validatePassword(input.newAdminPassword);
  if (passwordError) errors.push(passwordError);
  else if (input.newAdminPassword.length < ADMIN_PASSWORD_MIN_LENGTH)
    errors.push(`Mật khẩu admin phải có ít nhất ${ADMIN_PASSWORD_MIN_LENGTH} ký tự`);
  return errors;
}

export async function replaceAdmin(
  db: ReplaceAdminDb,
  input: ReplaceAdminInput,
  clock: () => number = () => Math.floor(Date.now() / 1000),
  newId: () => string = () => crypto.randomUUID(),
): Promise<ReplaceAdminResult> {
  const errors = validateReplaceAdminInput(input);
  if (errors.length) throw new Error(errors.join('; '));
  const oldEmail = input.oldAdminEmail.trim().toLowerCase();
  const newEmail = input.newAdminEmail.trim().toLowerCase();
  const name = input.newAdminName.trim();
  // Hash outside the transaction: PBKDF2 is slow and must not hold row locks.
  const passwordHash = await hashPassword(input.newAdminPassword);

  try {
    return await db.transaction(async (tx) => {
      const oldAdmin = await tx.prepare('SELECT id,role FROM users WHERE email=? FOR UPDATE')
        .bind(oldEmail).first();
      if (!oldAdmin) throw new Error('Không tìm thấy admin cũ');
      if (oldAdmin.role !== 'admin') throw new Error('Tài khoản cũ không phải admin');
      const oldAdminId = String(oldAdmin.id);

      const existing = await tx.prepare('SELECT id,role FROM users WHERE email=?')
        .bind(newEmail).first();
      if (existing && existing.role !== 'admin')
        throw new Error('Email admin mới đã thuộc về một tài khoản không phải admin');

      const t = clock();
      let newAdminId: string;
      let newAdminCreated = false;
      if (existing) {
        // Re-run: keep the existing admin and its password, only move what is left.
        newAdminId = String(existing.id);
      } else {
        newAdminId = newId();
        await tx.prepare(
          `INSERT INTO users (id,email,password,role,name,status,session_version,must_change_password,created_at,updated_at)
           VALUES (?,?,?,'admin',?,'active',0,0,?,?)`,
        ).bind(newAdminId, newEmail, passwordHash, name, t, t).run();
        newAdminCreated = true;
      }

      const moved = await tx.prepare('UPDATE notifications SET user_id=? WHERE user_id=?')
        .bind(newAdminId, oldAdminId).run();
      const notificationsMoved = moved.meta.changes;

      await tx.prepare('INSERT INTO audit_log (id,actor,action,ref,detail,created_at) VALUES (?,?,?,?,?,?)')
        .bind(newId(), 'script:replace-admin', 'admin.replace', newAdminId,
          `old_admin=${oldAdminId} created=${newAdminCreated} notifications_moved=${notificationsMoved}`, t)
        .run();

      const result = { applied: input.apply, oldAdminId, newAdminId, newAdminCreated, notificationsMoved };
      if (!input.apply) throw new DryRunRollback(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.result;
    throw error;
  }
}
