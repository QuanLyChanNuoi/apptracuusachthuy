// Lop du lieu D1 (async) thay cho better-sqlite3 dong bo cua ban Node.
// Nguyen tac tiet kiem CPU Worker (Free: 10ms/request):
// - Loc ung vien bang SQL/FTS5 truoc, chi cham diem tren tap nho.
// - Chi muc thuoc tinh san luc nap sach (trinh duyet), Worker chi doc bang drug_entries.
import {
  extractSearchTerms,
  normalizeDrugString,
  normalizeVietnamese,
  toDrugSkeleton,
} from '../../src/lib/textUtils';
import type { DrugSuggestion } from '../../src/types/lookup';

export type LookupStatus = 'found' | 'not_found' | 'policy_blocked';
export type SourceType = 'pdf' | 'txt' | 'md' | 'text';

export interface StoredDocumentMeta {
  id: string;
  title: string;
  sourceType: SourceType;
  isActive: boolean;
  status: string;
  chunkCount: number;
  charCount: number;
  driveFileId: string | null;
  driveUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeSummary {
  totalDocuments: number;
  activeDocuments: number;
  totalChunks: number;
  totalChars: number;
}

interface DocRow {
  id: string;
  title: string;
  source_type: SourceType;
  is_active: number;
  status: string;
  chunk_count: number;
  char_count: number;
  page_count: number | null;
  file_name: string | null;
  drive_file_id: string | null;
  drive_url: string | null;
  created_at: string;
  updated_at: string;
}

function toMeta(row: DocRow): StoredDocumentMeta {
  return {
    id: row.id,
    title: row.title,
    sourceType: row.source_type,
    isActive: row.is_active === 1,
    status: row.status,
    chunkCount: row.chunk_count,
    charCount: row.char_count,
    driveFileId: row.drive_file_id,
    driveUrl: row.drive_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getTotalLookups(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT total_lookups FROM lookup_stats WHERE id = 1')
    .first<{ total_lookups: number }>();
  return row?.total_lookups ?? 0;
}

export async function getKnowledgeSummary(db: D1Database): Promise<KnowledgeSummary> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total_documents,
         COALESCE(SUM(CASE WHEN is_active = 1 AND status = 'ready' THEN 1 ELSE 0 END), 0) AS active_documents,
         COALESCE(SUM(CASE WHEN is_active = 1 AND status = 'ready' THEN chunk_count ELSE 0 END), 0) AS total_chunks,
         COALESCE(SUM(CASE WHEN is_active = 1 AND status = 'ready' THEN char_count ELSE 0 END), 0) AS total_chars
       FROM documents`
    )
    .first<{
      total_documents: number;
      active_documents: number;
      total_chunks: number;
      total_chars: number;
    }>();
  return {
    totalDocuments: row?.total_documents ?? 0,
    activeDocuments: row?.active_documents ?? 0,
    totalChunks: row?.total_chunks ?? 0,
    totalChars: row?.total_chars ?? 0,
  };
}

export async function listAdminDocuments(db: D1Database): Promise<StoredDocumentMeta[]> {
  const { results } = await db
    .prepare('SELECT * FROM documents ORDER BY updated_at DESC')
    .all<DocRow>();
  return results.map(toMeta);
}

export async function getDocumentRow(db: D1Database, id: string): Promise<DocRow | null> {
  return db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<DocRow>();
}

export async function getAdminDocument(
  db: D1Database,
  id: string
): Promise<(StoredDocumentMeta & { content: string }) | null> {
  const row = await getDocumentRow(db, id);
  if (!row) return null;
  // Dung lai toan van tu cac doan (D1 khong luu 1 dong toan van lon).
  const { results } = await db
    .prepare(
      'SELECT content FROM document_chunks WHERE document_id = ? ORDER BY chunk_index ASC'
    )
    .bind(id)
    .all<{ content: string }>();
  return { ...toMeta(row), content: results.map((r) => r.content).join('\n\n') };
}

export { toMeta };
export type { DocRow };

// ---------------------------------------------------------------------------
// Tra cuu doan sach lien quan (FTS5 + cham diem rut gon tu ban Node)
// ---------------------------------------------------------------------------

export interface RetrievedPassage {
  documentId: string;
  docTitle: string;
  coverHint?: string;
  chunkIndex: number;
  pageStart?: number;
  content: string;
  prevTail?: string;
  nextHead?: string;
}

interface CandidateRow {
  id: number;
  document_id: string;
  doc_title: string;
  chunk_index: number;
  page_start: number | null;
  content: string;
  normalized_content: string;
  rank: number;
}

function escapeFtsToken(token: string): string {
  const safe = token.replace(/["*^():\\]/g, '').trim();
  return safe ? `"${safe}"` : '';
}

async function runFts(
  db: D1Database,
  query: string,
  rowLimit: number,
  into: Map<number, CandidateRow>,
  rankBias = 0
): Promise<void> {
  try {
    const { results } = await db
      .prepare(
        `SELECT c.id, c.document_id, d.title AS doc_title, c.chunk_index, c.page_start,
                c.content, c.normalized_content, bm25(chunks_fts) AS rank
         FROM chunks_fts
         JOIN document_chunks c ON c.id = chunks_fts.rowid
         JOIN documents d ON d.id = c.document_id
         WHERE chunks_fts MATCH ? AND d.is_active = 1 AND d.status = 'ready'
         ORDER BY rank ASC LIMIT ?`
      )
      .bind(query, rowLimit)
      .all<CandidateRow>();
    for (const r of results) {
      if (!into.has(r.id)) into.set(r.id, { ...r, rank: r.rank + rankBias });
    }
  } catch {
    // Cu phap FTS dac biet -> bo qua tang nay, tang sau van chay.
  }
}

export interface SearchOptions {
  speciesFilter?: 'all' | 'dog' | 'cat';
  lookupFocus?: 'auto' | 'protocol' | 'drug';
  extraTerms?: string[];
}

export async function searchRelevantPassages(
  db: D1Database,
  question: string,
  limit = 6,
  options?: SearchOptions
): Promise<RetrievedPassage[]> {
  const summary = await getKnowledgeSummary(db);
  if (summary.activeDocuments === 0 || summary.totalChunks === 0) return [];

  // Kho nho: dua thang toan bo doan vao ngu canh nhu ban Node.
  if (summary.totalChars <= 30000 && summary.totalChunks <= 30) {
    const { results } = await db
      .prepare(
        `SELECT c.document_id, d.title AS doc_title, c.chunk_index, c.page_start, c.content
         FROM document_chunks c JOIN documents d ON d.id = c.document_id
         WHERE d.is_active = 1 AND d.status = 'ready'
         ORDER BY d.updated_at DESC, c.chunk_index ASC LIMIT 30`
      )
      .all<{
        document_id: string;
        doc_title: string;
        chunk_index: number;
        page_start: number | null;
        content: string;
      }>();
    return results.map((r) => ({
      documentId: r.document_id,
      docTitle: r.doc_title,
      chunkIndex: r.chunk_index,
      pageStart: r.page_start ?? undefined,
      content: r.content,
    }));
  }

  const { specificRaw, specificNorm: extractedNorm, allNorm, bigrams } =
    extractSearchTerms(question);
  const extraNorm = (options?.extraTerms ?? [])
    .map((t) => normalizeVietnamese(t))
    .filter((t) => t.length >= 3 && !extractedNorm.includes(t));
  const specificNorm = [...extractedNorm, ...extraNorm.slice(0, 4)];
  if (specificNorm.length === 0) return [];

  const normalizedQuestion = normalizeVietnamese(question);
  const explicitDog = /\bcho\b/.test(normalizedQuestion);
  const explicitCat = /\bmeo\b/.test(normalizedQuestion);
  const asksDog =
    (explicitDog && !explicitCat) || (!explicitDog && !explicitCat && options?.speciesFilter === 'dog');
  const asksCat =
    (explicitCat && !explicitDog) || (!explicitDog && !explicitCat && options?.speciesFilter === 'cat');
  const asksTreatment =
    /\b(dieu tri|phac do|quy trinh|xu tri|cham soc|quan ly)\b/.test(normalizedQuestion) ||
    (options?.lookupFocus === 'protocol' && !/\b(lieu|luong|mg\/kg|ml\/kg|doses)\b/.test(normalizedQuestion));
  const asksDose =
    /\b(lieu|luong|mg|ml|mcg|doses)\b/.test(normalizedQuestion) || options?.lookupFocus === 'drug';

  const candidates = new Map<number, CandidateRow>();
  const rawTerms = specificRaw.map(escapeFtsToken).filter(Boolean);
  const normTerms = extractedNorm.map(escapeFtsToken).filter(Boolean);

  // Tang 1: tu co dau AND (phan biet "viem tuy" voi "viem tuy" khac dau)
  if (rawTerms.length >= 2) {
    await runFts(db, rawTerms.slice(0, 3).map((t) => `content:${t}`).join(' AND '), 40, candidates, -0.8);
  }
  // Tang 2: tu khong dau AND
  if (candidates.size < 25 && normTerms.length >= 2) {
    await runFts(db, normTerms.slice(0, 3).map((t) => `normalized_content:${t}`).join(' AND '), 40, candidates);
  }
  // Tang 3: OR (ke ca tu mo rong tu ten khac cua thuoc)
  if (candidates.size < 20) {
    const clauses = [
      ...specificRaw.map((t) => `content:${escapeFtsToken(t)}`),
      ...specificNorm.map((t) => `normalized_content:${escapeFtsToken(t)}`),
    ].filter((c) => !c.endsWith(':'));
    if (clauses.length > 0) await runFts(db, clauses.join(' OR '), 40, candidates);
  }
  if (candidates.size === 0) return [];

  const rawBigrams: string[] = [];
  for (let i = 0; i < specificRaw.length - 1; i++) {
    const pair = `${specificRaw[i]} ${specificRaw[i + 1]}`;
    if (pair.length >= 5) rawBigrams.push(pair);
  }

  const scored = [...candidates.values()].map((row) => {
    const lowerRaw = row.content.toLowerCase();
    const norm = row.normalized_content;
    let specificHits = 0;
    for (const t of specificNorm) if (norm.includes(t)) specificHits++;
    let rawHits = 0;
    for (const t of specificRaw) if (lowerRaw.includes(t)) rawHits++;
    let bigramHits = 0;
    for (const bg of bigrams) if (norm.includes(bg)) bigramHits++;
    let rawBigramHits = 0;
    for (const bg of rawBigrams) if (lowerRaw.includes(bg)) rawBigramHits++;
    let secondaryHits = 0;
    for (const t of allNorm) if (!specificNorm.includes(t) && norm.includes(t)) secondaryHits++;

    const phraseBonus =
      normalizedQuestion.length >= 6 && norm.includes(normalizedQuestion) ? 4 : 0;
    const tocPenalty = (row.content.match(/\.{6,}/g) || []).length >= 3 ? -3.2 : 0;
    const hasTreatment =
      norm.includes('dieu tri') || norm.includes('phac do') || norm.includes('khang sinh') ||
      norm.includes('treatment') || norm.includes('xu tri') || norm.includes('theo doi');
    const hasDose =
      norm.includes('doses') || norm.includes('mg/kg') || norm.includes('ml/kg') ||
      norm.includes('mcg/kg') || norm.includes('lieu');
    const hasMonograph =
      lowerRaw.includes('formulations:') || lowerRaw.includes('contraindications:') ||
      lowerRaw.includes('doses');
    const intentSignal =
      (asksTreatment && hasTreatment ? 2.0 : 0) +
      (asksDose && hasDose ? 2.2 : 0) +
      (asksDose && hasMonograph ? 3.5 : 0) +
      (!asksTreatment && !asksDose && (hasDose || hasTreatment) ? 0.5 : 0);

    const hasDog = /\b(cho|dogs?|canine)\b/.test(norm);
    const hasCat = /\b(meo|cats?|feline)\b/.test(norm);
    let speciesSignal = 0;
    if (asksDog) speciesSignal = hasDog && !hasCat ? 2.0 : hasDog ? 0.8 : hasCat ? -2.6 : 0;
    else if (asksCat) speciesSignal = hasCat && !hasDog ? 2.0 : hasCat ? 0.8 : hasDog ? -2.6 : 0;

    const head = norm.slice(0, 140);
    const headerBoost = specificNorm.some((t) => t.length >= 4 && head.includes(t)) ? 0.9 : 0;
    const bm25Boost = Math.max(0, -row.rank * 0.25);

    const score =
      (specificHits / specificNorm.length) * 7.5 +
      (specificRaw.length ? rawHits / specificRaw.length : 0) * 3.0 +
      specificHits * 1.4 +
      bigramHits * 2.0 +
      rawBigramHits * 2.5 +
      secondaryHits * 0.25 +
      phraseBonus + intentSignal + speciesSignal + headerBoost + bm25Boost + tocPenalty;
    return { row, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const effectiveLimit = Math.max(1, Math.min(limit, 12));
  const top = scored.slice(0, effectiveLimit).map((s) => s.row);
  const selected = new Set(top.map((h) => `${h.document_id}::${h.chunk_index}`));

  // Lay doan ke truoc/ke sau trong 1 truy van duy nhat.
  const neighborConds: string[] = [];
  const neighborParams: unknown[] = [];
  for (const hit of top) {
    for (const off of [-1, 1, 2, 3]) {
      const idx = hit.chunk_index + off;
      if (idx < 0 || selected.has(`${hit.document_id}::${idx}`)) continue;
      neighborConds.push('(document_id = ? AND chunk_index = ?)');
      neighborParams.push(hit.document_id, idx);
    }
  }
  const neighborMap = new Map<string, string>();
  if (neighborConds.length > 0) {
    const { results } = await db
      .prepare(
        `SELECT document_id, chunk_index, content FROM document_chunks WHERE ${neighborConds.join(' OR ')}`
      )
      .bind(...neighborParams)
      .all<{ document_id: string; chunk_index: number; content: string }>();
    for (const r of results) neighborMap.set(`${r.document_id}::${r.chunk_index}`, r.content);
  }

  return top.map((hit, idx) => {
    const prev = neighborMap.get(`${hit.document_id}::${hit.chunk_index - 1}`);
    const isMonograph =
      options?.lookupFocus === 'drug' || asksDose ||
      /formulations:|contraindications:|\bdoses\b/i.test(hit.content);
    const maxFollowing = (asksTreatment || isMonograph) && idx === 0 ? 3
      : (asksTreatment || isMonograph) && idx <= 2 ? 2 : 1;
    const budget = (asksTreatment || isMonograph) && idx === 0 ? 2500
      : (asksTreatment || isMonograph) && idx <= 2 ? 1500 : idx < 4 ? 450 : 200;
    let nextCombined = '';
    for (let off = 1; off <= maxFollowing; off++) {
      const next = neighborMap.get(`${hit.document_id}::${hit.chunk_index + off}`);
      if (!next) break;
      const addition = off === 1 ? next : next.slice(140);
      nextCombined += (nextCombined ? ' ' : '') + addition;
      if (nextCombined.length >= budget) break;
    }
    return {
      documentId: hit.document_id,
      docTitle: hit.doc_title,
      chunkIndex: hit.chunk_index,
      pageStart: hit.page_start ?? undefined,
      content: hit.content,
      prevTail: prev ? prev.slice(-220).trim() : undefined,
      nextHead: nextCombined ? nextCombined.slice(0, budget).trim() : undefined,
    };
  });
}

// ---------------------------------------------------------------------------
// Goi y ten thuoc (bang drug_entries tinh san)
// ---------------------------------------------------------------------------

interface DrugRow {
  name: string;
  display_name: string;
  aliases_json: string;
  redirect_to: string | null;
  norm_name: string;
  skeleton: string;
  norm_aliases_json: string;
}

interface DrugEntry {
  name: string;
  displayName: string;
  aliases: string[];
  redirectTo?: string;
  normName: string;
  skeletonName: string;
  normAliases: Array<{ raw: string; norm: string; skeleton: string }>;
}

function toEntry(r: DrugRow): DrugEntry {
  return {
    name: r.name,
    displayName: r.display_name,
    aliases: JSON.parse(r.aliases_json) as string[],
    redirectTo: r.redirect_to ?? undefined,
    normName: r.norm_name,
    skeletonName: r.skeleton,
    normAliases: JSON.parse(r.norm_aliases_json) as DrugEntry['normAliases'],
  };
}

const DRUG_SELECT = `SELECT e.name, e.display_name, e.aliases_json, e.redirect_to,
  e.norm_name, e.skeleton, e.norm_aliases_json
  FROM drug_entries e JOIN documents d ON d.id = e.document_id
  WHERE d.is_active = 1 AND d.status = 'ready'`;

function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 4) return 99;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function diceBigrams(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const mapA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    mapA.set(bg, (mapA.get(bg) ?? 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = mapA.get(bg) ?? 0;
    if (count > 0) {
      intersection++;
      mapA.set(bg, count - 1);
    }
  }
  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

// Cham diem port tu scoreEntryAgainstQuery cua ban Node.
function scoreEntry(
  entry: DrugEntry,
  qNorm: string,
  qSkeleton: string
): { score: number; matchType: DrugSuggestion['matchType']; matchedAlias?: string } | null {
  if (!qNorm) return null;
  if (entry.normName === qNorm) {
    return { score: 1.0, matchType: 'exact', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : undefined };
  }
  if (entry.normName.startsWith(qNorm)) {
    const lenPenalty = Math.min(0.08, (entry.normName.length - qNorm.length) * 0.003);
    return { score: 0.96 - lenPenalty, matchType: 'prefix', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : undefined };
  }
  if (qNorm.length >= 2 && entry.normName.split(' ').some((w) => w.startsWith(qNorm))) {
    return { score: 0.91, matchType: 'prefix', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : undefined };
  }
  if (qNorm.length >= 2 && entry.normName.includes(qNorm)) {
    return { score: 0.87, matchType: 'contains', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : undefined };
  }
  for (const alias of entry.normAliases) {
    if (alias.norm === qNorm) return { score: 0.93, matchType: 'alias', matchedAlias: `Tên khác / biệt dược: ${alias.raw}` };
    if (qNorm.length >= 2 && alias.norm.startsWith(qNorm)) return { score: 0.85, matchType: 'alias', matchedAlias: `Tên khác / biệt dược: ${alias.raw}` };
    if (qNorm.length >= 3 && alias.norm.includes(qNorm)) return { score: 0.81, matchType: 'alias', matchedAlias: `Tên khác / biệt dược: ${alias.raw}` };
  }
  if (qNorm.length < 3) return null;
  const targetName = entry.normName.replace(/\s+/g, '');
  const queryCompact = qNorm.replace(/\s+/g, '');
  if (entry.skeletonName === qSkeleton) {
    return { score: 0.89, matchType: 'fuzzy', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : 'Khớp phát âm gần giống' };
  }
  if (qSkeleton.length >= 3 && entry.skeletonName.startsWith(qSkeleton)) {
    return { score: 0.83, matchType: 'fuzzy', matchedAlias: 'Gần giống phần đầu tên hoạt chất' };
  }
  const sliceLen = Math.min(targetName.length, queryCompact.length + 1);
  const targetPrefix = targetName.slice(0, sliceLen);
  const distFull = damerauLevenshtein(queryCompact, targetName);
  const distSkel = damerauLevenshtein(qSkeleton, entry.skeletonName);
  const distPrefix = damerauLevenshtein(queryCompact, targetPrefix);
  const simFull = 1 - distFull / Math.max(queryCompact.length, targetName.length);
  const simSkel = 1 - distSkel / Math.max(qSkeleton.length, entry.skeletonName.length);
  const simPrefix = queryCompact.length >= 4
    ? 1 - distPrefix / Math.max(queryCompact.length, targetPrefix.length) : 0;
  const dice = diceBigrams(queryCompact, targetName);
  const firstCharBonus = queryCompact[0] === targetName[0] ? 0.04 : 0;
  const bestSim = Math.max(simFull, simSkel * 0.98, simPrefix * 0.9, dice * 0.92) + firstCharBonus;
  const maxAllowedDist = queryCompact.length <= 4 ? 1 : queryCompact.length <= 7 ? 2 : queryCompact.length <= 12 ? 3 : 4;
  const passes =
    distFull <= maxAllowedDist || distSkel <= maxAllowedDist ||
    (queryCompact.length >= 4 && distPrefix <= 1);
  if ((passes && bestSim >= 0.56) || bestSim >= 0.68) {
    return { score: Math.min(0.86, Number(bestSim.toFixed(3))), matchType: 'fuzzy', matchedAlias: entry.redirectTo ? `Xem: ${entry.redirectTo}` : undefined };
  }
  for (const alias of entry.normAliases) {
    const aCompact = alias.norm.replace(/\s+/g, '');
    if (aCompact.length < 4) continue;
    const aDist = Math.min(
      damerauLevenshtein(queryCompact, aCompact),
      damerauLevenshtein(qSkeleton, alias.skeleton)
    );
    const aSim = 1 - aDist / Math.max(queryCompact.length, aCompact.length);
    if (aDist <= 2 && aSim >= 0.62) {
      return { score: Math.min(0.8, Number(aSim.toFixed(3))), matchType: 'fuzzy', matchedAlias: `Gần giống với tên khác: ${alias.raw}` };
    }
  }
  return null;
}

export async function suggestDrugs(
  db: D1Database,
  rawQuery: string,
  limit = 8
): Promise<{ suggestions: DrugSuggestion[]; hasExactOrPrefix: boolean }> {
  const qNorm = normalizeDrugString(rawQuery);
  if (!qNorm) return { suggestions: [], hasExactOrPrefix: false };
  const qSkeleton = toDrugSkeleton(qNorm);
  const like = `%${qNorm.replace(/[%_]/g, '')}%`;

  // Loc bang SQL: khop truc tiep/ten khac/phat am truoc.
  const { results: direct } = await db
    .prepare(
      `${DRUG_SELECT} AND (e.norm_name LIKE ? OR e.norm_aliases_json LIKE ? OR e.skeleton LIKE ?)
       LIMIT 200`
    )
    .bind(like, like, `${qSkeleton.slice(0, Math.max(3, qSkeleton.length - 1))}%`)
    .all<DrugRow>();

  const byKey = new Map<string, DrugEntry>();
  for (const r of direct) byKey.set(r.norm_name, toEntry(r));

  // Neu it ket qua truc tiep, mo rong sang cung chu cai dau de bat loi go (fuzzy).
  if (byKey.size < limit && qNorm.length >= 3) {
    const first = qNorm[0];
    const { results: bucket } = await db
      .prepare(`${DRUG_SELECT} AND (e.norm_name LIKE ? OR e.skeleton LIKE ?) LIMIT 250`)
      .bind(`${first}%`, `${qSkeleton[0]}%`)
      .all<DrugRow>();
    for (const r of bucket) if (!byKey.has(r.norm_name)) byKey.set(r.norm_name, toEntry(r));
  }

  const scored: Array<DrugSuggestion & { canonicalKey: string }> = [];
  for (const entry of byKey.values()) {
    const match = scoreEntry(entry, qNorm, qSkeleton);
    if (!match) continue;
    const targetName = entry.redirectTo || entry.name;
    scored.push({
      name: targetName,
      displayName: entry.redirectTo ? `${entry.name} → ${entry.redirectTo}` : entry.displayName,
      matchedAlias: match.matchedAlias,
      matchType: match.matchType,
      similarity: match.score,
      canonicalKey: normalizeDrugString(targetName),
    });
  }
  scored.sort((a, b) =>
    b.similarity !== a.similarity
      ? b.similarity - a.similarity
      : a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  );
  const deduped: DrugSuggestion[] = [];
  const seen = new Set<string>();
  let hasExactOrPrefix = false;
  for (const item of scored) {
    if (seen.has(item.canonicalKey)) continue;
    seen.add(item.canonicalKey);
    if (item.matchType === 'exact' || item.matchType === 'prefix' || item.matchType === 'contains') {
      hasExactOrPrefix = true;
    }
    deduped.push({
      name: item.name,
      displayName: item.displayName,
      ...(item.matchedAlias ? { matchedAlias: item.matchedAlias } : {}),
      matchType: item.matchType,
      similarity: item.similarity,
    });
    if (deduped.length >= limit) break;
  }
  return { suggestions: deduped, hasExactOrPrefix };
}

export async function listDrugsByPrefix(
  db: D1Database,
  prefix: string,
  limit = 40
): Promise<DrugSuggestion[]> {
  const cleanPrefix = normalizeDrugString(prefix).replace(/\s+/g, '');
  if (!cleanPrefix) return [];
  const { results } = await db
    .prepare(
      `${DRUG_SELECT} AND e.redirect_to IS NULL AND e.norm_name LIKE ?
       ORDER BY e.norm_name ASC LIMIT ?`
    )
    .bind(`${cleanPrefix}%`, limit * 2)
    .all<DrugRow>();
  const out: DrugSuggestion[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    if (seen.has(r.norm_name)) continue;
    seen.add(r.norm_name);
    const entry = toEntry(r);
    const aliasHint = entry.aliases.slice(0, 2).join(', ');
    out.push({
      name: entry.name,
      displayName: entry.displayName,
      ...(aliasHint ? { matchedAlias: `Biệt dược / tên khác: ${aliasHint}` } : {}),
      matchType: 'prefix',
      similarity: 1,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function getAvailableDrugInitials(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT UPPER(SUBSTR(e.name, 1, 1)) AS ch
       FROM drug_entries e JOIN documents d ON d.id = e.document_id
       WHERE d.is_active = 1 AND d.status = 'ready' AND e.redirect_to IS NULL`
    )
    .all<{ ch: string }>();
  return results.map((r) => r.ch).filter((c) => /^[A-Z]$/.test(c)).sort();
}

const QUERY_SKIP_TOKENS = new Set([
  'lieu','luong','thuoc','hoat','chat','cho','meo','va','theo','sach','tai','thong','tin',
  'chuyen','khao','cach','dung','duong','tiem','uong','bao','nhieu','la','gi','cua','ve',
  'nhu','the','nao','benh','dieu','tri','tren','o','hoi','xin','bi','co','duoc','khong',
  'mg','kg','ml','mcg',
]);

export async function findDidYouMeanDrugs(
  db: D1Database,
  rawQuestion: string,
  limit = 6,
  excludeExactNames: string[] = []
): Promise<DrugSuggestion[]> {
  const normQ = normalizeDrugString(rawQuestion);
  if (!normQ) return [];
  const excluded = new Set(excludeExactNames.map((n) => normalizeDrugString(n)));
  const tokens = normQ.split(' ').filter((t) => t.length >= 3 && !QUERY_SKIP_TOKENS.has(t));
  const candidateQueries: string[] = [];
  if (tokens.length > 0 && tokens.length <= 3) candidateQueries.push(tokens.join(' '));
  for (const t of tokens) if (!candidateQueries.includes(t)) candidateQueries.push(t);
  if (candidateQueries.length === 0) candidateQueries.push(normQ);

  const merged = new Map<string, DrugSuggestion>();
  for (const q of candidateQueries.slice(0, 4)) {
    const { suggestions } = await suggestDrugs(db, q, limit * 2);
    for (const s of suggestions) {
      const k = normalizeDrugString(s.name);
      if (excluded.has(k)) continue;
      const existing = merged.get(k);
      if (!existing || s.similarity > existing.similarity) merged.set(k, s);
    }
  }
  return [...merged.values()].sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

export async function expandDrugAliasesForSearch(
  db: D1Database,
  termsNorm: string[]
): Promise<string[]> {
  const terms = termsNorm.map((t) => normalizeDrugString(t)).filter((t) => t.length >= 3);
  if (terms.length === 0) return [];
  // Khop dung ten/bi danh, cong khop tien to cho cach go thieu chu cuoi
  // (vd "ketamin" -> "ketamine") de lay dung doan sach cua thuoc.
  const conds = terms
    .map(() => '(e.norm_name = ? OR e.norm_aliases_json LIKE ? OR (length(?) >= 5 AND e.norm_name LIKE ?))')
    .join(' OR ');
  const params: string[] = [];
  for (const t of terms) params.push(t, `%"norm":"${t}"%`, t, `${t}%`);
  const { results } = await db
    .prepare(`${DRUG_SELECT} AND (${conds}) LIMIT 30`)
    .bind(...params)
    .all<DrugRow>();
  const extra: string[] = [];
  const seen = new Set(terms);
  for (const r of results) {
    const entry = toEntry(r);
    const targets = [
      entry.normName,
      ...(entry.redirectTo ? [normalizeDrugString(entry.redirectTo)] : []),
      ...entry.normAliases.map((a) => a.norm),
    ];
    for (const target of targets) {
      for (const word of target.split(' ')) {
        if (word.length >= 3 && !seen.has(word)) {
          seen.add(word);
          extra.push(word);
        }
      }
    }
  }
  return extra.slice(0, 6);
}
