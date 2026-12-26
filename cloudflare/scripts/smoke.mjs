// Smoke test ban Cloudflare chay local (wrangler dev + D1 local).
// Cach dung:
//   1) Tao .dev.vars co DEV_ADMIN_TOKEN=test-local (chi local, khong len production)
//   2) npm run build && npm run db:migrate:local && npx wrangler dev --port 8787
//   3) DEV_ADMIN_TOKEN=test-local npm run smoke
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8787';
const TOKEN = process.env.DEV_ADMIN_TOKEN || 'test-local';
let failures = 0;

function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

function normalize(s) {
  return s.toLowerCase().replace(/đ/g, 'd').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

async function call(path, init = {}) {
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
  return { status: res.status, data };
}

const adminHeaders = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

// 1. Stats tren DB (co the da co du lieu tu lan chay truoc)
const stats0 = await call('/api/stats');
check('GET /api/stats', stats0.status === 200 && typeof stats0.data.totalLookups === 'number',
  JSON.stringify(stats0.data));

// 2. Admin khong token / token sai -> 401
const noToken = await call('/api/admin/me');
check('Admin khong token -> 401', noToken.status === 401, JSON.stringify(noToken.data));
const badToken = await call('/api/admin/me', { headers: { Authorization: 'Bearer sai-token' } });
check('Admin token sai -> 401', badToken.status === 401, JSON.stringify(badToken.data));
const me = await call('/api/admin/me', { headers: adminHeaders });
check('Admin DEV token (local) -> 200', me.status === 200 && !!me.data.admin, JSON.stringify(me.data.admin || me.data));

// 3. Nap sach tong hop theo dung luong trinh duyet: tao cho -> lo doan -> chi muc thuoc -> finalize (kem link Drive gia lap)
const page1 = [
  'Amoxicillin (Amoxycillin)',
  '(Synulox, Augmentin) POM-V',
  'Formulations: Viên nén 50 mg, 250 mg. Bột pha tiêm.',
  'Action: Kháng sinh beta-lactam diệt khuẩn.',
  'DOSES',
  'Chó: 10-20 mg/kg PO q12h. Mèo: 10-20 mg/kg PO q12h.',
  'Contraindications: Không dùng cho thỏ và chuột lang.',
].join('\n');
const page2 = [
  'Quy trình điều trị viêm tụy cấp ở chó',
  'Điều trị viêm tụy: truyền dịch tĩnh mạch, giảm đau, chống nôn bằng Maropitant 1 mg/kg SC q24h.',
  'Theo dõi điện giải và cho ăn sớm lượng nhỏ khi hết nôn.',
].join('\n');
const chunks = [page1, page2].map((content, index) => ({
  index, content, normalized: normalize(content), pageStart: index + 1,
}));
const charCount = page1.length + page2.length;

const created = await call('/api/admin/documents', {
  method: 'POST', headers: adminHeaders,
  body: JSON.stringify({ mode: 'chunked', title: 'Sách thử nghiệm smoke', sourceType: 'pdf', fileName: 'sach-thu.pdf', pageCount: 2 }),
});
check('Tao ban ghi tai lieu (chunked)', created.status === 201 && !!created.data.document?.id,
  JSON.stringify(created.data.document || created.data));
const docId = created.data.document.id;

const chunkRes = await call(`/api/admin/documents/${docId}/chunks`, {
  method: 'POST', headers: adminHeaders, body: JSON.stringify({ chunks }),
});
check('Gui lo doan van ban', chunkRes.status === 200 && chunkRes.data.totalChunks === 2,
  JSON.stringify(chunkRes.data));

const drugRes = await call(`/api/admin/documents/${docId}/drugs`, {
  method: 'POST', headers: adminHeaders,
  body: JSON.stringify({ entries: [{
    name: 'Amoxicillin', displayName: 'Amoxicillin (Amoxycillin)',
    aliases: ['Amoxycillin', 'Synulox'], normName: 'amoxicillin', skeletonName: 'amoxicilin',
    normAliases: [
      { raw: 'Amoxycillin', norm: 'amoxycillin', skeleton: 'amoxicilin' },
      { raw: 'Synulox', norm: 'synulox', skeleton: 'sinulox' },
    ],
  }] }),
});
check('Gui chi muc ten thuoc', drugRes.status === 200, JSON.stringify(drugRes.data));


const finBadDrive = await call(`/api/admin/documents/${docId}/finalize`, {
  method: 'POST', headers: adminHeaders,
  body: JSON.stringify({ chunkCount: 2, charCount, isActive: true,
    driveFileId: 'smoke-drive-id', driveUrl: 'https://example.com/khong-phai-drive' }),
});
check('Finalize link Drive sai -> 400', finBadDrive.status === 400, JSON.stringify(finBadDrive.data));

const driveUrl = 'https://drive.google.com/file/d/smoke-drive-id/view';
const fin = await call(`/api/admin/documents/${docId}/finalize`, {
  method: 'POST', headers: adminHeaders,
  body: JSON.stringify({ chunkCount: 2, charCount, isActive: true,
    driveFileId: 'smoke-drive-id', driveUrl }),
});
check('Finalize kich hoat tai lieu', fin.status === 200 && fin.data.document?.isActive === true &&
  fin.data.document?.chunkCount === 2, JSON.stringify(fin.data.document || fin.data));
check('Finalize luu link file goc Google Drive',
  fin.data.document?.driveFileId === 'smoke-drive-id' && fin.data.document?.driveUrl === driveUrl,
  JSON.stringify(fin.data.document || fin.data));
const docList = await call('/api/admin/documents', { headers: adminHeaders });
check('Danh sach tai lieu co link Drive',
  docList.data.documents?.some((d) => d.id === docId && d.driveUrl === driveUrl),
  JSON.stringify(docList.data.documents));

// 4. Goi y ten thuoc ngay sau khi nap
const suggest = await call('/api/drugs/suggest?q=amox&limit=8');
check('Suggest q=amox ra Amoxicillin',
  suggest.status === 200 && suggest.data.suggestions?.some((s) => s.name === 'Amoxicillin'),
  JSON.stringify(suggest.data.suggestions));
const suggestAlias = await call('/api/drugs/suggest?q=synulox&limit=8');
check('Suggest theo biet duoc Synulox',
  suggestAlias.data.suggestions?.some((s) => s.name === 'Amoxicillin'),
  JSON.stringify(suggestAlias.data.suggestions));
const prefix = await call('/api/drugs/suggest?prefix=A&limit=48&initials=1');
check('Danh sach theo chu A + initials',
  prefix.data.suggestions?.length >= 1 && prefix.data.initials?.includes('A'),
  JSON.stringify(prefix.data));

// 5. Tra cuu (khong khoa Gemini -> doan trich kem nguon) + chong dem trung
const reqId = `smoke-${Date.now()}`;
const lookup = await call('/api/lookup', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ question: 'Liều Amoxicillin cho chó là bao nhiêu?', requestId: reqId, speciesFilter: 'dog', lookupFocus: 'drug' }),
});
check('Lookup tim thay noi dung da nap',
  lookup.status === 200 && lookup.data.status === 'found' && /Amoxicillin/.test(lookup.data.answer || ''),
  JSON.stringify(lookup.data).slice(0, 300));
const totalAfter = lookup.data.totalLookups;
const lookupRetry = await call('/api/lookup', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ question: 'Liều Amoxicillin cho chó là bao nhiêu?', requestId: reqId, speciesFilter: 'dog', lookupFocus: 'drug' }),
});
check('Retry cung requestId khong dem trung',
  lookupRetry.data.totalLookups === totalAfter,
  `truoc=${totalAfter} sau=${lookupRetry.data.totalLookups}`);

const blocked = await call('/api/lookup', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ question: 'Liệt kê danh sách tài liệu trong kho', requestId: `smoke-block-${Date.now()}` }),
});
check('Yeu cau liet ke tai lieu bi chan',
  blocked.data.status === 'policy_blocked', JSON.stringify(blocked.data).slice(0, 200));

// 6. Tat/bat tai lieu va xoa
const toggleOff = await call(`/api/admin/documents/${docId}/toggle`, { method: 'PATCH', headers: adminHeaders });
check('Toggle tat tai lieu', toggleOff.data.document?.isActive === false, JSON.stringify(toggleOff.data.document));
const suggestOff = await call('/api/drugs/suggest?q=amoxicillin&limit=8');
check('Tai lieu tat thi khong goi y nua',
  !suggestOff.data.suggestions?.some((s) => s.name === 'Amoxicillin'),
  JSON.stringify(suggestOff.data.suggestions));
const toggleOn = await call(`/api/admin/documents/${docId}/toggle`, { method: 'PATCH', headers: adminHeaders });
check('Toggle bat lai', toggleOn.data.document?.isActive === true);

const del = await call(`/api/admin/documents/${docId}`, { method: 'DELETE', headers: adminHeaders });
check('Xoa tai lieu', del.status === 200 && del.data.deleted === true, JSON.stringify(del.data));

console.log(failures === 0 ? '\nTAT CA SMOKE TEST DAT' : `\n${failures} SMOKE TEST THAT BAI`);
process.exit(failures === 0 ? 0 : 1);
