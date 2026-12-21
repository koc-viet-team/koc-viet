// Usage (dry run by default, nothing is written):
//   OLD_ADMIN_EMAIL=... NEW_ADMIN_EMAIL=... NEW_ADMIN_NAME=... NEW_ADMIN_PASSWORD=... \
//     npx tsx src/scripts/replace-admin.ts [--apply]
// Reads DATABASE_URL from back-end/.env or the environment. Never prints the password.
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { PostgresD1Adapter } from '../database/d1-adapter.js';
import { replaceAdmin, type ReplaceAdminDb } from '../modules/core/lib/replaceAdmin.js';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

async function main() {
  const apply = process.argv.includes('--apply');
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const result = await replaceAdmin(new PostgresD1Adapter(pool) as unknown as ReplaceAdminDb, {
      oldAdminEmail: process.env.OLD_ADMIN_EMAIL || '',
      newAdminEmail: process.env.NEW_ADMIN_EMAIL || '',
      newAdminName: process.env.NEW_ADMIN_NAME || '',
      newAdminPassword: process.env.NEW_ADMIN_PASSWORD || '',
      apply,
    });
    console.log(apply ? 'ĐÃ ÁP DỤNG' : 'CHẠY THỬ (đã rollback, chưa ghi gì). Thêm --apply để ghi thật.');
    console.log(`  admin cũ id:            ${result.oldAdminId}`);
    console.log(`  admin mới id:           ${result.newAdminId}`);
    console.log(`  tạo admin mới:          ${result.newAdminCreated ? 'có' : 'không (đã tồn tại, giữ nguyên mật khẩu)'}`);
    console.log(`  thông báo được chuyển:  ${result.notificationsMoved}`);
    console.log('  admin cũ: KHÔNG thay đổi (chưa khóa).');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Lỗi:', error instanceof Error ? error.message : 'không xác định');
  process.exitCode = 1;
});
