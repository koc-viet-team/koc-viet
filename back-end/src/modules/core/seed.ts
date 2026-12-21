// @ts-nocheck -- compatibility core migrated from the original Worker; type incrementally by domain.
import { now, uid } from './db.js';
import { hashPassword, validatePassword } from './lib/password.js';
import kolProfiles from './data/kol-profiles.json' with { type: 'json' };

// Vietnamese seed data. Deterministic (no Math.random) so tests are reproducible.
export const TIERS = [
  { name: 'Nano',  min: 200000,  max: 1500000,  minF: 1000,   maxF: 10000,   fee: 5 },
  { name: 'Micro', min: 1000000, max: 10000000, minF: 10000,  maxF: 100000,  fee: 5 },
  { name: 'Mid',   min: 8000000, max: 25000000, minF: 100000, maxF: 300000,  fee: 4 },
  { name: 'Macro', min: 20000000,max: 60000000, minF: 300000, maxF: 1000000, fee: 3 },
  // Mega has no business maximum. A high technical ceiling keeps the existing
  // numeric validation/storage contract while the UI presents it as "from".
  { name: 'Mega',  min: 50000000,max: 9000000000000000, minF: 1000000, maxF: 9000000000000000, fee: 3 },
];

export const CATEGORIES = ['Thời trang','Mỹ phẩm','Ẩm thực','Công nghệ','Mẹ & Bé','Du lịch','Gia dụng','Sức khỏe','Thương mại điện tử','Giáo dục','Tài chính cá nhân'];
// Fallback for Address Kit's official 34 province/city list (effective 01/07/2025).
export const PROVINCES = [
  'Thành phố Hà Nội', 'Tỉnh Cao Bằng', 'Tỉnh Tuyên Quang', 'Tỉnh Điện Biên',
  'Tỉnh Lai Châu', 'Tỉnh Sơn La', 'Tỉnh Lào Cai', 'Tỉnh Thái Nguyên',
  'Tỉnh Lạng Sơn', 'Tỉnh Quảng Ninh', 'Tỉnh Bắc Ninh', 'Tỉnh Phú Thọ',
  'Thành phố Hải Phòng', 'Tỉnh Hưng Yên', 'Tỉnh Ninh Bình', 'Tỉnh Thanh Hóa',
  'Tỉnh Nghệ An', 'Tỉnh Hà Tĩnh', 'Tỉnh Quảng Trị', 'Thành phố Huế',
  'Thành phố Đà Nẵng', 'Tỉnh Quảng Ngãi', 'Tỉnh Gia Lai', 'Tỉnh Khánh Hòa',
  'Tỉnh Đắk Lắk', 'Tỉnh Lâm Đồng', 'Tỉnh Đồng Nai', 'Thành phố Hồ Chí Minh',
  'Tỉnh Tây Ninh', 'Tỉnh Đồng Tháp', 'Tỉnh Vĩnh Long', 'Tỉnh An Giang',
  'Thành phố Cần Thơ', 'Tỉnh Cà Mau',
];

function tierOf(followers) {
  // Tier boundaries are based on follower count only.
  if (followers >= 1000000) return 'Mega';
  if (followers >= 300000) return 'Macro';
  if (followers >= 100000) return 'Mid';
  if (followers >= 10000) return 'Micro';
  return 'Nano';
}
export { tierOf };

// Deterministic pseudo-value from a seed integer (replaces Math.random in seeding).
function det(n, lo, hi) { const x = ((n * 2654435761) % 1000) / 1000; return lo + (hi - lo) * x; }

async function seedState(env) {
  const row = await env.DB.prepare(`SELECT v FROM _meta WHERE k='seeded'`).first();
  return row ? row.v : null;
}

const DEMO_ACCOUNT_META_KEY = 'demo_account_ids_v1';
const DEMO_ACCOUNT_DEFS = [
  { role: 'koc', legacyEmailDigest: '244a592fe6daae779dd72c97ac2f2ff9bdfdd2e3ddec52eeb4b3208f72b6d0cb', legacyName: 'Nguyễn Thu Hà' },
  { role: 'business', legacyEmailDigest: 'ad20c8ed6861f7a3f16c3744f0bea897a977f263e67a3ac5a48de0975ca1ad92', legacyName: 'Cocoon' },
  { role: 'admin', legacyEmailDigest: 'd19c3797a50f46c96530318a35e0e57a63b8c7b74cdd2adcff72fbbc69543f2d', legacyName: 'Admin NetViet' },
];

async function ensureDemoAccountIds(env) {
  const saved = await env.DB.prepare('SELECT v FROM _meta WHERE k=?')
    .bind(DEMO_ACCOUNT_META_KEY).first();
  if (saved?.v) {
    try {
      const ids = JSON.parse(saved.v);
      if (ids && typeof ids === 'object') return ids;
    } catch (_) {}
  }

  // Backfill existing databases created before demo IDs were persisted. Match only
  // known seed identities so a real account can never become publicly listed by accident.
  const ids = {};
  for (const def of DEMO_ACCOUNT_DEFS) {
    const user = await env.DB.prepare(
      `SELECT id FROM users
       WHERE role=? AND (encode(sha256(convert_to(email, 'UTF8')), 'hex')=? OR name=?)
       ORDER BY created_at ASC LIMIT 1`
    ).bind(def.role, def.legacyEmailDigest, def.legacyName).first();
    if (user?.id) ids[def.role] = user.id;
  }
  if (Object.keys(ids).length) {
    await env.DB.prepare(
      `INSERT INTO _meta (k,v) VALUES (?,?)
       ON CONFLICT(k) DO UPDATE SET v=excluded.v`
    ).bind(DEMO_ACCOUNT_META_KEY, JSON.stringify(ids)).run();
  }
  return ids;
}

// Preserve the existing sign-in policy for accounts already stored in the database.
export function demoAccountsEnabled(env) {
  const configured = String(env.DEMO_ACCOUNTS_ENABLED || '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(configured);
}

export function demoSeedEnabled(env) {
  return env.NODE_ENV === 'development' && env.DEMO_ACCOUNTS_ENABLED === 'true';
}

function demoCredentials(env, role) {
  const prefix = 'DEMO_' + role.toUpperCase();
  return { email: String(env[prefix + '_EMAIL'] || '').trim().toLowerCase(), password: env[prefix + '_PASSWORD'] };
}

export async function getDemoAccounts(env) {
  if (!demoAccountsEnabled(env)) return [];
  const ids = await ensureDemoAccountIds(env);
  const accounts = [];
  for (const def of DEMO_ACCOUNT_DEFS) {
    const id = ids[def.role];
    if (!id) continue;
    const user = await env.DB.prepare(
      'SELECT role,email FROM users WHERE id=? AND role=? AND status=?'
    ).bind(id, def.role, 'active').first();
    if (user) {
      accounts.push({
        role: user.role,
        email: String(user.email || ''),
      });
    }
  }
  return accounts;
}

export async function getDemoAccount(env, role) {
  if (!demoAccountsEnabled(env)) return null;
  const normalizedRole = String(role || '').trim().toLowerCase();
  if (!DEMO_ACCOUNT_DEFS.some(def => def.role === normalizedRole)) return null;
  const ids = await ensureDemoAccountIds(env);
  const id = ids[normalizedRole];
  if (!id) return null;
  return env.DB.prepare('SELECT * FROM users WHERE id=? AND role=? AND status=?')
    .bind(id, normalizedRole, 'active').first();
}

export async function isDemoUser(env, userId) {
  const ids = await ensureDemoAccountIds(env);
  return Object.values(ids).includes(userId);
}

export const KOC_AVATARS = {
  'Nguyễn Thu Hà': '/images/koc-avatars/nguyen-thu-ha.jpg',
  'Trần Minh Quân': '/images/koc-avatars/tran-minh-quan.jpg',
  'Lê Phương Anh': '/images/koc-avatars/le-phuong-anh.jpg',
  'Phạm Gia Bảo': '/images/koc-avatars/pham-gia-bao.jpg',
  'Võ Thanh Trúc': '/images/koc-avatars/vo-thanh-truc.jpg',
  'Đặng Hoàng Long': '/images/koc-avatars/dang-hoang-long.jpg',
  'Bùi Ngọc Mai': '/images/koc-avatars/bui-ngoc-mai.jpg',
  'Hồ Anh Tuấn': '/images/koc-avatars/ho-anh-tuan.jpg',
  'Đỗ Thùy Linh': '/images/koc-avatars/do-thuy-linh.jpg',
  'Ngô Quốc Việt': '/images/koc-avatars/ngo-quoc-viet.jpg',
  'Trịnh Bảo Ngọc': '/images/koc-avatars/trinh-bao-ngoc.jpg',
  'Lý Hải Đăng': '/images/koc-avatars/ly-hai-dang.jpg',
};

// Stable replacements for existing KOC profiles that previously used external,
// randomly generated avatars. Keying by profile ID avoids changing a different
// account that happens to share the same display name.
export const KOC_PROFILE_AVATAR_OVERRIDES = {
  '58b98467-00a6-43cd-9775-656c85c91208': '/images/koc-avatars/nguyen-ho-viet-khoa.jpg',
};

// Introductory prices for the platform's sample KOCs. They sit close to the
// floor of each tier to encourage a first booking without devaluing creator
// work. Real KOCs and admin-configured tier bands are never overwritten.
export const KOC_DEMO_PRICES = {
  'Nguyễn Thu Hà': { 'Mỹ phẩm': 22_000_000, 'Thời trang': 24_000_000 },
  'Trần Minh Quân': { 'Công nghệ': 9_000_000, 'Gia dụng': 8_500_000 },
  'Lê Phương Anh': { 'Ẩm thực': 1_500_000, 'Du lịch': 1_700_000 },
  'Phạm Gia Bảo': { 'Thời trang': 1_300_000 },
  'Võ Thanh Trúc': { 'Mẹ & Bé': 1_200_000, 'Sức khỏe': 1_400_000 },
  'Đặng Hoàng Long': { 'Công nghệ': 350_000 },
  'Bùi Ngọc Mai': { 'Mỹ phẩm': 9_000_000, 'Sức khỏe': 9_500_000 },
  'Hồ Anh Tuấn': { 'Ẩm thực': 300_000 },
  'Đỗ Thùy Linh': { 'Gia dụng': 1_200_000, 'Mẹ & Bé': 1_400_000 },
  'Ngô Quốc Việt': { 'Du lịch': 22_000_000, 'Công nghệ': 23_000_000 },
  'Trịnh Bảo Ngọc': { 'Thời trang': 250_000, 'Du lịch': 300_000 },
  'Lý Hải Đăng': { 'Sức khỏe': 1_300_000 },
};

export async function syncKocCatalog(env) {
  const demoPhone = (index) => `09${10_000_000 + index * 111_111}`;
  const sampleIndex = new Map(Object.keys(KOC_AVATARS).map((name, index) => [name, index]));
  const avatarStatements = Object.entries(KOC_AVATARS).map(([name, avatar], index) =>
    env.DB.prepare('UPDATE kocs SET avatar=? WHERE name=? AND phone=?')
      .bind(avatar, name, demoPhone(index)));
  const profileAvatarStatements = Object.entries(KOC_PROFILE_AVATAR_OVERRIDES).map(([id, avatar]) =>
    env.DB.prepare('UPDATE kocs SET avatar=? WHERE id=?')
      .bind(avatar, id));
  const priceStatements = Object.entries(KOC_DEMO_PRICES).flatMap(
    ([name, prices]) => Object.entries(prices).map(([category, price]) =>
      env.DB.prepare(
        `UPDATE koc_prices SET price=?
         WHERE category=? AND koc_id IN (
           SELECT id FROM kocs WHERE name=? AND phone=?
         )`,
      ).bind(price, category, name, demoPhone(sampleIndex.get(name)))),
  );
  const statements = [...avatarStatements, ...profileAvatarStatements, ...priceStatements];
  if (statements.length) await env.DB.batch(statements);
}

let _seedReady = false;
let _seedPromise = null;
const SEED_EXTRAS_META_KEY = 'seed_extras_guard_v1';

export async function ensureSeedData(env) {
  if (_seedReady) return;
  if (!_seedPromise) {
    _seedPromise = (async () => {
      const { results = [] } = await env.DB.prepare(
        `SELECT k,v FROM _meta WHERE k IN ('seeded',?, 'qc_fixtures_v1')`,
      ).bind(SEED_EXTRAS_META_KEY).all();
      const guards = new Map(results.map(row => [row.k, row.v]));
      if (
        guards.get('seeded') === 'done' &&
        guards.get('qc_fixtures_v1') === 'done'
      ) {
        await syncKocCatalog(env);
        return;
      }
      await seedIfEmpty(env);
      await seedExtras(env);
    })();
  }
  try {
    await _seedPromise;
    _seedReady = true;
  } catch (error) {
    _seedPromise = null;
    throw error;
  }
}

export async function seedIfEmpty(env) {
  // Atomic guard: _meta.k is PRIMARY KEY, so the INSERT succeeds for exactly one
  // request even under concurrency. That request runs the seed; every OTHER
  // concurrent request loses the INSERT and must WAIT until seeding is 'done'
  // before returning — otherwise it would query a half-seeded DB (the flaky bug).
  try {
    await env.DB.prepare(`INSERT INTO _meta (k,v) VALUES ('seeded','running')`).run();
  } catch (e) {
    for (let i = 0; i < 150; i++) {
      const st = await seedState(env);
      if (st === 'done') {
        await syncKocCatalog(env);
        return;
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return; // ~15s timeout safeguard
  }
  try {
    await doSeed(env);
    await env.DB.prepare(`UPDATE _meta SET v='done' WHERE k='seeded'`).run();
    await syncKocCatalog(env);
  } catch (e) {
    // Failed midway — clear the guard so a later request can retry cleanly.
    try { await env.DB.prepare(`DELETE FROM _meta WHERE k='seeded'`).run(); } catch (_) {}
    throw e;
  }
}

async function doSeed(env) {
  const t = now();
  const kocDefs = [
    ['Nguyễn Thu Hà','TP.HCM',['Mỹ phẩm','Thời trang'],820000,6.2,[['TikTok','@thuha',920000],['Instagram','@thuha',540000]],true],
    ['Trần Minh Quân','Hà Nội',['Công nghệ','Gia dụng'],210000,4.8,[['YouTube','MinhQuanTech',260000]],false],
    ['Lê Phương Anh','Đà Nẵng',['Ẩm thực','Du lịch'],68000,7.1,[['TikTok','@phuonganhfood',72000]],true],
    ['Phạm Gia Bảo','TP.HCM',['Thời trang'],44000,5.5,[['Instagram','@giabaostyle',44000]],false],
    ['Võ Thanh Trúc','Cần Thơ',['Mẹ & Bé','Sức khỏe'],15600,8.3,[['Facebook','Trúc Mẹ Bỉm',18000]],false],
    ['Đặng Hoàng Long','Hải Phòng',['Công nghệ'],9200,6.0,[['TikTok','@longtech',9200]],false],
    ['Bùi Ngọc Mai','Hà Nội',['Mỹ phẩm','Sức khỏe'],132000,5.9,[['TikTok','@ngocmai',150000]],true],
    ['Hồ Anh Tuấn','Nghệ An',['Ẩm thực'],5400,9.1,[['Facebook','Tuấn Food',6000]],false],
    ['Đỗ Thùy Linh','Bình Dương',['Gia dụng','Mẹ & Bé'],27000,6.7,[['TikTok','@thuylinh',30000]],false],
    ['Ngô Quốc Việt','Khánh Hòa',['Du lịch','Công nghệ'],390000,4.2,[['YouTube','Việt Travel',420000]],true],
    ['Trịnh Bảo Ngọc','Lâm Đồng',['Thời trang','Du lịch'],2100,10.5,[['Instagram','@baongoc',2100]],false],
    ['Lý Hải Đăng','Thanh Hóa',['Sức khỏe'],62000,5.1,[['TikTok','@haidang',63000]],false],
  ];

  const stmts = [];
  const kocIds = [];
  kocDefs.forEach((d, i) => {
    const [name, prov, cats, fol, eng, socials, ai] = d;
    const id = uid(); kocIds.push({ id, name, cats });
    const tier = tierOf(fol, eng);
    const accepting = {}; cats.forEach(c => accepting[c] = true);
    const rating = (4 + det(i + 1, 0, 1)).toFixed(1); // deterministic 4.0–5.0
    stmts.push(env.DB.prepare(
      `INSERT INTO kocs (id,name,phone,tier,province,avatar,bio,followers,engagement,categories,socials,status,accepting,ai_clone,rating,reviews_count,completed_bookings,contract_hash,leader,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, name, '09'+(10000000+i*111111), tier, prov, KOC_AVATARS[name] || '',
      `KOC ${tier} chuyên ${cats.join(', ')}. Hợp tác uy tín, nội dung chất lượng.`,
      fol, eng, JSON.stringify(cats), JSON.stringify(socials.map(s=>({platform:s[0],handle:s[1],followers:s[2]}))),
      'active', JSON.stringify(accepting), ai?1:0,
      rating, 8+i, 5+i, 'HASH'+i, i===0?1:0, t - i*86400));
    // prices per category within tier range (deterministic)
    const tr = TIERS.find(x => x.name === tier);
    cats.forEach((c, ci) => {
      const price = KOC_DEMO_PRICES[name]?.[c]
        ?? Math.round((tr.min + (tr.max - tr.min) * det(i*7 + ci + 3, 0.3, 0.7)) / 100000) * 100000;
      stmts.push(env.DB.prepare(`INSERT INTO koc_prices (id,koc_id,category,price) VALUES (?,?,?,?)`)
        .bind(uid(), id, c, price));
    });
  });

  const bizDefs = [
    ['Công ty TNHH Mỹ phẩm Cocoon','cocoon@biz.vn','Chị Lan'],
    ['Điện máy XANH Store','xanh@biz.vn','Anh Hùng'],
    ['Thời trang Yody','yody@biz.vn','Chị Thảo'],
    ['Sữa hạt NutiFood','nuti@biz.vn','Anh Khoa'],
    ['Du lịch Vietravel','vietravel@biz.vn','Chị My'],
  ];
  const bizIds = [];
  bizDefs.forEach((b, i) => {
    const id = uid(); bizIds.push(id);
    stmts.push(env.DB.prepare(`INSERT INTO businesses (id,name,email,contact,created_at) VALUES (?,?,?,?,?)`)
      .bind(id, b[0], b[1], b[2], t - i*86400));
  });

  const demoAccountIds = {};
  if (demoSeedEnabled(env)) {
    for (const { role, legacyName } of DEMO_ACCOUNT_DEFS) {
      const { email, password } = demoCredentials(env, role);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || validatePassword(password))
        throw new Error('Configure a local demo email and strong password for role ' + role);
      const id = uid();
      demoAccountIds[role] = id;
      stmts.push(env.DB.prepare(
        'INSERT INTO users (id,email,password,role,name,koc_id,business_id,created_at) VALUES (?,?,?,?,?,?,?,?)'
      ).bind(id, email, await hashPassword(password), role, legacyName,
        role === 'koc' ? kocIds[0].id : null, role === 'business' ? bizIds[0] : null, t));
    }
  }
  stmts.push(env.DB.prepare(
    `INSERT INTO _meta (k,v) VALUES (?,?)
     ON CONFLICT(k) DO UPDATE SET v=excluded.v`
  ).bind(DEMO_ACCOUNT_META_KEY, JSON.stringify(demoAccountIds)));

  await env.DB.batch(stmts);

  // bookings in various states (deterministic codes)
  const bset = [];
  let seq = 0;
  const B = (bi, ki, cat, price, status, extra={}) => {
    const id = uid(); const escrow = status==='rejected' ? 0 : price;
    const code = 'BK' + String(100000 + (seq * 13337) % 899999);
    seq++;
    bset.push(env.DB.prepare(
      `INSERT INTO bookings (id,code,business_id,koc_id,category,price,escrow,product_link,requirements,deadline,status,reject_reason,post_link,post_platform,type,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id,code,bizIds[bi],kocIds[ki].id,cat,price,escrow,
      'https://sanpham.demo.vn/product/'+(1000+ki),'Quay video review 60s, tự nhiên, có gắn link affiliate.','2025-08-30',
      status, extra.reason||null, extra.post||null, extra.platform||null, extra.type||'marketplace', t-3600*(seq+1), t-1800*(seq+1)));
    return id;
  };
  B(0,0,'Mỹ phẩm',12000000,'pending');
  B(1,1,'Công nghệ',3500000,'confirmed');
  B(2,2,'Ẩm thực',900000,'producing');
  const bDemoPosted = B(1,0,'Thời trang',9000000,'posted',{post:'https://tiktok.com/@thuha/video/999',platform:'TikTok'});
  const bDemoDone = B(4,0,'Mỹ phẩm',10000000,'completed',{post:'https://tiktok.com/@thuha/video/888',platform:'TikTok'});
  const bPosted = B(0,6,'Mỹ phẩm',4500000,'posted',{post:'https://tiktok.com/@ngocmai/video/123',platform:'TikTok'});
  const bSettling = B(3,4,'Mẹ & Bé',800000,'settling',{post:'https://facebook.com/reel/456',platform:'Facebook'});
  const bDone = B(4,9,'Du lịch',18000000,'completed',{post:'https://youtube.com/watch?v=abc',platform:'YouTube'});
  B(2,3,'Thời trang',2000000,'rejected',{reason:'Sản phẩm không phù hợp hình ảnh kênh.'});
  B(1,5,'Công nghệ',700000,'confirmed');
  await env.DB.batch(bset);

  // affiliate + wallet + ledger for posted/completed (deterministic short codes)
  const sc = (n) => 'kv' + String(1000000 + (n * 48611) % 8999999).toString(36);
  const w = [];
  w.push(env.DB.prepare(`INSERT INTO affiliate (id,booking_id,koc_id,short_code,clicks,orders,commission) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),bDemoPosted,kocIds[0].id,sc(1),890,42,1260000));
  w.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),kocIds[0].id,'booking',Math.round(10000000*0.95),'settled','Phí booking (95%)',t-90000));
  w.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),kocIds[0].id,'commission',1260000,'pending','Hoa hồng affiliate (chờ đối soát)',t-5000));
  w.push(env.DB.prepare(`INSERT INTO affiliate (id,booking_id,koc_id,short_code,clicks,orders,commission) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),bPosted,kocIds[6].id,sc(2),340,18,540000));
  w.push(env.DB.prepare(`INSERT INTO affiliate (id,booking_id,koc_id,short_code,clicks,orders,commission) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),bDone,kocIds[9].id,sc(3),1200,64,2100000));
  w.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),kocIds[9].id,'booking',Math.round(18000000*0.95),'settled','Phí booking BK (95%)',t-86400));
  w.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),kocIds[9].id,'commission',2100000,'settled','Hoa hồng affiliate',t-80000));
  w.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(uid(),kocIds[6].id,'commission',540000,'pending','Hoa hồng affiliate (chờ đối soát)',t-3600));
  w.push(env.DB.prepare(`INSERT INTO ledger (id,kind,amount,ref,note,created_at) VALUES (?,?,?,?,?,?)`)
    .bind(uid(),'service_fee',Math.round(18000000*0.05),bDone,'Phí dịch vụ 5%',t-86400));
  // aiclone registrations
  [0,6,9,2].forEach(k => w.push(env.DB.prepare(`INSERT INTO aiclone (id,koc_id,status,created_at) VALUES (?,?,?,?)`)
    .bind(uid(),kocIds[k].id,'registered',t)));
  await env.DB.batch(w);

  await seedExtras(env);
}

// Idempotent: seed the production KOL catalog + one affiliate booking demo. Runs on every
// boot but only inserts when the table is empty, so existing production data is untouched.
export async function seedExtras(env) {
  await seedQcFixtures(env);
  const kolCount = Number(await env.DB.prepare('SELECT COUNT(*) c FROM kol_profiles').first('c'))||0;
  if (kolCount > 0) return;
  const t = now();
  const kw = kolProfiles.map((profile) =>
    env.DB.prepare(`INSERT INTO kol_profiles (id,name,field,fanbase,channels,media_kit,ref_price,price_hidden,premium,avatar,bio,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(
        profile.id,
        profile.name,
        profile.field,
        profile.fanbase,
        JSON.stringify(profile.channels || []),
        profile.media_kit,
        profile.ref_price,
        profile.price_hidden,
        profile.premium,
        profile.avatar,
        profile.bio,
        profile.status,
        profile.created_at,
      ),
  );
  await env.DB.batch(kw);

  // ---- one affiliate booking demo (accepted → link generated → orders). Look up real ids. ----
  const koc = await env.DB.prepare(`SELECT id FROM kocs WHERE status='active' AND categories LIKE '%Mỹ phẩm%' ORDER BY followers ASC LIMIT 1`).first()
    || await env.DB.prepare(`SELECT id FROM kocs WHERE status='active' LIMIT 1`).first();
  const biz = await env.DB.prepare('SELECT id FROM businesses LIMIT 1').first();
  if (!koc || !biz) return; // no base data yet
  const kocId = koc.id, bizId = biz.id;
  const affBkId = uid();
  const affLinkId = uid();
  const trackCode = 'kvsp'+kocId.slice(0,4);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO bookings (id,code,business_id,koc_id,category,price,escrow,product_link,requirements,deadline,status,type,booking_type,platform,product_url,commission_rate,platform_fee_rate,post_link,post_platform,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(affBkId,'AF'+String(200100),bizId,kocId,'Mỹ phẩm',0,0,
        'https://sanpham.demo.vn/serum-vitc','Review serum + gắn link affiliate Shopee, gắn #quangcao.','2025-09-15',
        'posted','marketplace','affiliate','Shopee','https://shopee.vn/serum-vitc-i.123.456',12,0.01,
        'https://tiktok.com/@ngocmai/video/aff1','TikTok',t-7200,t-3600),
    env.DB.prepare(`INSERT INTO affiliate_links (id,booking_id,koc_id,tracking_code,generated_url,platform,status,clicks,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(affLinkId,affBkId,kocId,trackCode,
        'https://shopee.vn/serum-vitc-i.123.456?aff_platform=Shopee&koc_id='+kocId+'&booking_id='+affBkId+'&sub_id='+trackCode,
        'Shopee','active',420,t-3600),
  ]);
  const ordDefs = [
    ['SP20100234',850000,'confirmed'],
    ['SP20100235',1200000,'pending'],
    ['SP20100236',600000,'cancelled'],
  ];
  const ow = [];
  ordDefs.forEach((o,i)=>{
    const gmv=o[1], comm=Math.round(gmv*0.12), fee=Math.round(gmv*0.01);
    ow.push(env.DB.prepare(`INSERT INTO affiliate_orders (id,affiliate_link_id,koc_id,booking_id,platform_order_id,gmv,commission_amount,platform_fee,status,ip,device,flagged,ordered_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(uid(),affLinkId,kocId,affBkId,o[0],gmv,comm,fee,o[2],'113.161.0.'+i,'Chrome/Android',0,t-1800*(i+1)));
    if (o[2]!=='cancelled') ow.push(env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(uid(),kocId,'commission',comm,'pending',`Hoa hồng affiliate AF200100 · đơn ${o[0]}`,t-1800*(i+1)));
  });
  await env.DB.batch(ow);
}

// Additive, idempotent fixtures for KOC acceptance/QC flows. Kept separate from
// the original seed guard so existing local databases also receive the scenarios.
export async function seedQcFixtures(env) {
  if (!demoSeedEnabled(env)) return;
  const demoAccountIds = await ensureDemoAccountIds(env);
  const demoUser = demoAccountIds.koc
    ? await env.DB.prepare(
        `SELECT id,koc_id,email FROM users WHERE id=? AND role='koc'`,
      ).bind(demoAccountIds.koc).first()
    : null;
  const business = await env.DB.prepare(
    `SELECT b.id FROM users u JOIN businesses b ON b.id=u.business_id
     WHERE u.id=? AND u.role='business' LIMIT 1`,
  ).bind(demoAccountIds.business || "").first()
    || await env.DB.prepare(`SELECT id FROM businesses ORDER BY created_at DESC LIMIT 1`).first();
  if (!demoUser?.koc_id || !business?.id) return;

  const t = now();
  const kocId = demoUser.koc_id;
  const bizId = business.id;
  // Keep legacy demo profiles editable even when they predate payout columns.
  await env.DB.prepare(
    `UPDATE kocs SET
       email=COALESCE(NULLIF(email,''),?),
       bank_name=COALESCE(NULLIF(bank_name,''),'Vietcombank'),
       bank_bin=COALESCE(NULLIF(bank_bin,''),'970436'),
       bank_account=COALESCE(NULLIF(bank_account,''),'0123456789'),
       bank_owner=COALESCE(NULLIF(bank_owner,''),'NGUYEN THU HA')
     WHERE id=?`
  ).bind(demoUser.email, kocId).run();

  const marker = await env.DB.prepare(`SELECT v FROM _meta WHERE k='qc_fixtures_v1'`).first();
  if (marker) {
    // Older local fixtures selected the oldest business record (Vietravel),
    // while the only demo business account belongs to Cocoon. Keep these
    // exact fixture bookings reachable from the account used to test them.
    await env.DB.prepare(
      `UPDATE bookings SET business_id=?,updated_at=?
       WHERE code IN ('AF-QC-001','CB-QC-001')`,
    ).bind(bizId, now()).run();
    return;
  }

  // Existing fixed-fee data now explicitly demonstrates both Review and Quảng cáo.
  const fixed = await env.DB.prepare(
    `SELECT id FROM bookings WHERE koc_id=? AND COALESCE(booking_type,'ad')='ad'
     ORDER BY created_at ASC, rowid ASC`
  ).bind(kocId).all();
  for (let i = 0; i < fixed.results.length; i++) {
    await env.DB.prepare(`UPDATE bookings SET content_type=? WHERE id=?`)
      .bind(i % 2 === 0 ? 'review' : 'advertising', fixed.results[i].id).run();
  }

  const affiliateBookingId = uid();
  const comboBookingId = uid();
  const affiliateLinkId = uid();
  const comboLinkId = uid();
  const affiliateCode = 'AF-QC-001';
  const comboCode = 'CB-QC-001';

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO bookings (id,code,business_id,koc_id,category,price,escrow,product_link,requirements,deadline,status,type,booking_type,content_type,platform,product_url,commission_rate,platform_fee_rate,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(affiliateBookingId, affiliateCode, bizId, kocId, 'Mỹ phẩm', 0, 0,
      'https://sanpham.demo.vn/affiliate-qc', 'Video trải nghiệm và gắn link affiliate.', '2026-08-15',
      'confirmed', 'marketplace', 'affiliate', 'affiliate', 'Shopee',
      'https://shopee.vn/san-pham-affiliate-qc', 12, 0.01, t - 7200, t - 7000),
    env.DB.prepare(
      `INSERT INTO bookings (id,code,business_id,koc_id,category,price,escrow,product_link,requirements,deadline,status,type,booking_type,content_type,platform,product_url,commission_rate,platform_fee_rate,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(comboBookingId, comboCode, bizId, kocId, 'Thời trang', 9000000, 9000000,
      'https://sanpham.demo.vn/combo-qc', 'Review sản phẩm kết hợp quảng cáo và affiliate.', '2026-08-20',
      'pending', 'marketplace', 'combo', 'combo', 'TikTok Shop',
      'https://shop.tiktok.com/view/product/combo-qc', 10, 0.01, t - 3600, t - 3500),
    env.DB.prepare(
      `INSERT INTO affiliate_links (id,booking_id,koc_id,tracking_code,generated_url,platform,status,clicks,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).bind(affiliateLinkId, affiliateBookingId, kocId, 'qcaff001',
      `https://shopee.vn/san-pham-affiliate-qc?sub_id=qcaff001`, 'Shopee', 'active', 186, t - 6800),
    env.DB.prepare(
      `INSERT INTO affiliate_links (id,booking_id,koc_id,tracking_code,generated_url,platform,status,clicks,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).bind(comboLinkId, comboBookingId, kocId, 'qccombo001',
      `https://shop.tiktok.com/view/product/combo-qc?sub_id=qccombo001`, 'TikTok Shop', 'active', 92, t - 3400),
  ]);

  const orderDefs = [
    ['QC-ORDER-EXPECTED', 800000, 96000, 'pending', t - 6000],
    ['QC-ORDER-RECONCILED', 1250000, 150000, 'confirmed', t - 5200],
    ['QC-ORDER-CANCELLED', 640000, 76800, 'cancelled', t - 4400],
    ['QC-ORDER-REFUNDED', 980000, 117600, 'refunded', t - 3600],
  ];
  const orderStatements = [];
  for (const [orderId, gmv, commission, status, orderedAt] of orderDefs) {
    orderStatements.push(env.DB.prepare(
      `INSERT INTO affiliate_orders (id,affiliate_link_id,koc_id,booking_id,platform_order_id,gmv,commission_amount,platform_fee,status,ip,device,flagged,ordered_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(uid(), affiliateLinkId, kocId, affiliateBookingId, orderId, gmv, commission,
      Math.round(gmv * 0.01), status, '113.161.20.10', 'Chrome/Android', 0, orderedAt));
  }

  orderStatements.push(
    env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(uid(), kocId, 'commission', 96000, 'expected', `Hoa hồng dự kiến ${affiliateCode} · đơn QC-ORDER-EXPECTED`, t - 6000),
    env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(uid(), kocId, 'commission', 150000, 'reconciled', `Hoa hồng đã đối soát ${affiliateCode} · đơn QC-ORDER-RECONCILED`, t - 5200),
    env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(uid(), kocId, 'commission', 210000, 'paid', `Hoa hồng đã thanh toán kỳ trước`, t - 90000),
    env.DB.prepare(`INSERT INTO wallet_tx (id,koc_id,type,amount,status,note,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(uid(), kocId, 'commission', 117600, 'refunded', `Hoa hồng bị hoàn · đơn QC-ORDER-REFUNDED`, t - 3500),
    env.DB.prepare(`INSERT INTO notifications (id,user_id,type,title,message,href,is_read,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(uid(), demoUser.id, 'booking', 'Booking Combo mới', `${comboCode} đang chờ bạn xác nhận.`, '#/bookings', 0, t - 3300),
    env.DB.prepare(`INSERT INTO notifications (id,user_id,type,title,message,href,is_read,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(uid(), demoUser.id, 'commission', 'Hoa hồng đã đối soát', '150.000đ từ đơn QC-ORDER-RECONCILED đã được đối soát.', '#/wallet', 0, t - 2500),
    env.DB.prepare(`INSERT INTO notifications (id,user_id,type,title,message,href,is_read,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(uid(), demoUser.id, 'refund', 'Đơn affiliate đã hoàn', 'QC-ORDER-REFUNDED đã hoàn; hoa hồng 117.600đ không được ghi nhận.', '#/affiliate', 1, t - 1800),
    env.DB.prepare(`INSERT INTO _meta (k,v) VALUES ('qc_fixtures_v1','done')`)
  );
  await env.DB.batch(orderStatements);
}
// @ts-nocheck -- compatibility core migrated from the original Worker; type incrementally by domain.
