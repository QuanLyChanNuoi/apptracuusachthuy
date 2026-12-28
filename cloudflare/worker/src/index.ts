// Worker chinh: phuc vu giao dien tinh (Workers Static Assets) + API /api/*.
// Contract API giu nguyen ban Node (server.ts), cong them cac endpoint nap sach
// theo lo (chunks/drugs/finalize) de trinh duyet quan tri boc PDF va gui dan,
// tranh vuot gioi han 10ms CPU/request cua Workers Free.
import type { Env } from './env';
import { requireAdmin } from './auth';
import {
  getAdminDocument,
  getAvailableDrugInitials,
  getDocumentRow,
  getKnowledgeSummary,
  getTotalLookups,
  listAdminDocuments,
  listDrugsByPrefix,
  suggestDrugs,
  toMeta,
  type SourceType,
} from './db';
import { LookupServiceError, processPublicLookup } from './lookup';
import {
  backfillProposalTranslations,
  checkOpenSources,
  getSourceSchedule,
  listSourceProposals,
  runScheduledSourceCheck,
  setProposalStatus,
  updateSourceSchedule,
} from './sources';
import { chunkText, cleanExtractedText } from '../../src/lib/textUtils';

const MAX_DIRECT_CONTENT_CHARS = 60000;
const MAX_CHUNKS_PER_BATCH = 60;
const MAX_DRUGS_PER_BATCH = 200;

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    },
  });
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  if (!origin) return {};
  const url = new URL(req.url);
  const allowed = new Set([
    'https://localhost',
    'capacitor://localhost',
    ...(env.CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  ]);
  if (origin === url.origin || allowed.has(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    };
  }
  return {};
}

async function readJson<T>(req: Request, maxBytes = 2 * 1024 * 1024): Promise<T | null> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > maxBytes) return null;
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

function newDocId(): string {
  return `doc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function validDocId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{4,64}$/.test(id);
}

function detectSourceType(raw: unknown, fileName?: string): SourceType {
  if (raw === 'pdf' || raw === 'txt' || raw === 'md' || raw === 'text') return raw;
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.txt')) return 'txt';
  return 'text';
}

interface ChunkInput {
  index: number;
  content: string;
  normalized: string;
  pageStart?: number;
}

interface DrugInput {
  name: string;
  displayName: string;
  aliases: string[];
  redirectTo?: string;
  normName: string;
  skeletonName: string;
  normAliases: Array<{ raw: string; norm: string; skeleton: string }>;
}

async function insertChunks(db: D1Database, docId: string, chunks: ChunkInput[]): Promise<void> {
  if (chunks.length === 0) return;
  await db.batch(
    chunks.map((c) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO document_chunks (document_id, chunk_index, page_start, content, normalized_content)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(docId, c.index, c.pageStart ?? null, c.content, c.normalized)
    )
  );
}

async function insertDrugs(db: D1Database, docId: string, entries: DrugInput[]): Promise<void> {
  if (entries.length === 0) return;
  await db.batch(
    entries.map((e) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO drug_entries
             (document_id, name_key, name, display_name, aliases_json, redirect_to, norm_name, skeleton, norm_aliases_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          docId,
          e.normName,
          e.name.slice(0, 120),
          e.displayName.slice(0, 160),
          JSON.stringify((e.aliases || []).slice(0, 20)),
          e.redirectTo ? e.redirectTo.slice(0, 120) : null,
          e.normName.slice(0, 160),
          e.skeletonName.slice(0, 160),
          JSON.stringify((e.normAliases || []).slice(0, 20))
        )
    )
  );
}

async function summaryWithIndexing(env: Env) {
  return { ...(await getKnowledgeSummary(env.DB)), indexing: false };
}

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const method = req.method;

  // ----- API cong khai -----
  if (path === '/api/stats' && method === 'GET') {
    return json({ totalLookups: await getTotalLookups(env.DB) });
  }

  if (path === '/api/drugs/suggest' && method === 'GET') {
    try {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
      const prefix = (url.searchParams.get('prefix') || '').trim().slice(0, 12);
      const includeInitials =
        url.searchParams.get('initials') === '1' || url.searchParams.get('initials') === 'true';
      const rawLimit = Number(url.searchParams.get('limit'));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.max(1, Math.min(48, Math.floor(rawLimit)))
        : 8;
      const initials = includeInitials ? await getAvailableDrugInitials(env.DB) : undefined;
      if (prefix) {
        const suggestions = await listDrugsByPrefix(env.DB, prefix, limit);
        return json({ suggestions, hasExactOrPrefix: suggestions.length > 0, ...(initials ? { initials } : {}) });
      }
      if (!q) {
        return json({ suggestions: [], hasExactOrPrefix: false, ...(initials ? { initials } : {}) });
      }
      const result = await suggestDrugs(env.DB, q, limit);
      return json({ ...result, ...(initials ? { initials } : {}) });
    } catch (err) {
      console.error('Drug suggest error:', err);
      return json({ error: 'Không thể dò tên hoạt chất lúc này.' }, 500);
    }
  }

  if (path === '/api/lookup' && method === 'POST') {
    const body = await readJson<{
      question?: unknown;
      requestId?: unknown;
      speciesFilter?: unknown;
      lookupFocus?: unknown;
    }>(req, 64 * 1024);
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    const requestId = typeof body?.requestId === 'string' ? body.requestId.trim() : '';
    const speciesFilter =
      body?.speciesFilter === 'dog' || body?.speciesFilter === 'cat' ? body.speciesFilter : 'all';
    const lookupFocus =
      body?.lookupFocus === 'protocol' || body?.lookupFocus === 'drug' ? body.lookupFocus : 'auto';
    if (!question) {
      return json({ error: 'Vui lòng nhập câu hỏi trước khi tra cứu.', totalLookups: await getTotalLookups(env.DB) }, 400);
    }
    if (question.length > 1000) {
      return json(
        { error: 'Câu hỏi quá dài (tối đa 1.000 ký tự). Vui lòng rút gọn và thử lại.', totalLookups: await getTotalLookups(env.DB) },
        400
      );
    }
    if (!requestId || requestId.length < 8 || requestId.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(requestId)) {
      return json({ error: 'Mã yêu cầu không hợp lệ.', totalLookups: await getTotalLookups(env.DB) }, 400);
    }
    try {
      const result = await processPublicLookup(env, question, requestId, { speciesFilter, lookupFocus });
      return json(result);
    } catch (err) {
      console.error('Lookup error:', err);
      if (err instanceof LookupServiceError) {
        return json({ error: err.message, totalLookups: await getTotalLookups(env.DB) }, err.statusCode);
      }
      return json(
        { error: 'Không thể xử lý yêu cầu tra cứu vào lúc này. Vui lòng thử lại sau.', totalLookups: await getTotalLookups(env.DB) },
        500
      );
    }
  }

  // ----- API quan tri -----
  if (path.startsWith('/api/admin/')) {
    const auth = await requireAdmin(req, env);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    const admin = auth.admin;

    if (path === '/api/admin/me' && method === 'GET') {
      return json({
        admin,
        totalLookups: await getTotalLookups(env.DB),
        summary: await summaryWithIndexing(env),
      });
    }

    if (path === '/api/admin/source-schedule' && method === 'GET') {
      // Dich bo sung tieu de cu chua co ban dich tieng Viet.
      await backfillProposalTranslations(env).catch(() => 0);
      return json({
        schedule: await getSourceSchedule(env.DB),
        proposals: await listSourceProposals(env.DB),
      });
    }

    if (path === '/api/admin/source-schedule' && method === 'PUT') {
      const body = await readJson<Record<string, unknown>>(req);
      if (!body) return json({ error: 'Dữ liệu lịch không hợp lệ.' }, 400);
      return json({ schedule: await updateSourceSchedule(env.DB, body) });
    }

    if (path === '/api/admin/source-schedule/check' && method === 'POST') {
      const result = await checkOpenSources(env);
      return json({
        ...result,
        schedule: await getSourceSchedule(env.DB),
        proposals: await listSourceProposals(env.DB),
      });
    }

    const proposalMatch = /^\/api\/admin\/source-proposals\/([^/]+)$/.exec(path);
    if (proposalMatch && method === 'PATCH') {
      const body = await readJson<{ status?: unknown }>(req);
      const status = typeof body?.status === 'string' ? body.status : '';
      const ok = await setProposalStatus(env.DB, proposalMatch[1], status);
      if (!ok) return json({ error: 'Không cập nhật được đề xuất.' }, 400);
      return json({ proposals: await listSourceProposals(env.DB) });
    }

    if (path === '/api/admin/stats' && method === 'GET') {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS lookup_events (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           question TEXT NOT NULL,
           status TEXT NOT NULL,
           created_at TEXT NOT NULL
         )`
      ).run();
      const top = await env.DB.prepare(
        `SELECT question, COUNT(*) AS cnt FROM lookup_events
         WHERE status = 'found' GROUP BY question ORDER BY cnt DESC LIMIT 15`
      ).all<{ question: string; cnt: number }>();
      const notFound = await env.DB.prepare(
        `SELECT question, COUNT(*) AS cnt FROM lookup_events
         WHERE status = 'not_found' GROUP BY question ORDER BY cnt DESC LIMIT 15`
      ).all<{ question: string; cnt: number }>();
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const ingestedToday = await env.DB.prepare(
        `SELECT COALESCE(SUM(chunk_count), 0) AS chunks, COUNT(*) AS docs
         FROM documents WHERE updated_at >= ?`
      )
        .bind(todayStart.toISOString())
        .first<{ chunks: number; docs: number }>();
      const chunksToday = ingestedToday?.chunks ?? 0;
      return json({
        topLookups: top.results ?? [],
        notFoundLookups: notFound.results ?? [],
        ingestToday: {
          documentsUpdated: ingestedToday?.docs ?? 0,
          chunks: chunksToday,
          // Uoc tinh: moi doan ghi kem chi muc FTS/phu ~4 dong ghi.
          estimatedRowsWritten: chunksToday * 4,
          dailyLimit: 100000,
        },
      });
    }

    if (path === '/api/admin/documents' && method === 'GET') {
      return json({
        documents: await listAdminDocuments(env.DB),
        totalLookups: await getTotalLookups(env.DB),
        summary: await summaryWithIndexing(env),
      });
    }

    if (path === '/api/admin/documents' && method === 'POST') {
      const body = await readJson<{
        title?: unknown;
        content?: unknown;
        sourceType?: unknown;
        mode?: unknown;
        fileName?: unknown;
        pageCount?: unknown;
        drugEntries?: DrugInput[];
      }>(req);
      if (!body) return json({ error: 'Dữ liệu gửi lên không hợp lệ hoặc quá lớn.' }, 400);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const fileName = typeof body.fileName === 'string' ? body.fileName.slice(0, 255) : undefined;
      const sourceType = detectSourceType(body.sourceType, fileName);
      const now = new Date().toISOString();
      const id = newDocId();

      if (body.mode === 'chunked') {
        // Tao ban ghi cho (uploading, chua kich hoat); trinh duyet gui tiep cac lo doan.
        const finalTitle = (title || `Tài liệu nội bộ (${new Date().toLocaleDateString('vi-VN')})`).slice(0, 160);
        await env.DB.prepare(
          `INSERT INTO documents (id, title, source_type, is_active, status, chunk_count, char_count, page_count, file_name, created_at, updated_at)
           VALUES (?, ?, ?, 0, 'uploading', 0, 0, ?, ?, ?, ?)`
        )
          .bind(
            id, finalTitle, sourceType,
            typeof body.pageCount === 'number' ? Math.floor(body.pageCount) : null,
            fileName ?? null, now, now
          )
          .run();
        const row = await getDocumentRow(env.DB, id);
        return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) }, 201);
      }

      // Duong truc tiep (tuong thich ban cu): noi dung nho, Worker tu cat doan.
      const content = typeof body.content === 'string' ? cleanExtractedText(body.content) : '';
      if (!title || title.length > 160) {
        return json({ error: 'Vui lòng nhập tiêu đề tài liệu (tối đa 160 ký tự).' }, 400);
      }
      if (content.length < 10) {
        return json({ error: 'Nội dung tài liệu cần có ít nhất 10 ký tự.' }, 400);
      }
      if (content.length > MAX_DIRECT_CONTENT_CHARS) {
        return json(
          { error: 'Nội dung quá dài để gửi một lần. Vui lòng tải lên bằng tệp để hệ thống nạp theo từng phần.' },
          413
        );
      }
      const chunks = chunkText(content);
      await env.DB.prepare(
        `INSERT INTO documents (id, title, source_type, is_active, status, chunk_count, char_count, file_name, created_at, updated_at)
         VALUES (?, ?, ?, 1, 'ready', ?, ?, ?, ?, ?)`
      )
        .bind(id, title.slice(0, 160), sourceType, chunks.length, content.length, fileName ?? null, now, now)
        .run();
      await insertChunks(env.DB, id, chunks);
      if (Array.isArray(body.drugEntries)) {
        await insertDrugs(env.DB, id, body.drugEntries.slice(0, MAX_DRUGS_PER_BATCH));
      }
      const row = await getDocumentRow(env.DB, id);
      return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) }, 201);
    }

    const docMatch = /^\/api\/admin\/documents\/([^/]+)(\/(chunks|drugs|finalize|toggle))?$/.exec(path);
    if (docMatch) {
      const docId = decodeURIComponent(docMatch[1]);
      const sub = docMatch[3];
      if (!validDocId(docId)) return json({ error: 'Mã tài liệu không hợp lệ.' }, 400);
      const existing = await getDocumentRow(env.DB, docId);
      if (!existing) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
      const now = new Date().toISOString();

      if (!sub && method === 'GET') {
        const doc = await getAdminDocument(env.DB, docId);
        if (!doc) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
        return json({ document: doc });
      }

      if (sub === 'progress' && method === 'GET') {
        const count = await env.DB
          .prepare(
            'SELECT COUNT(*) AS cnt, COALESCE(MAX(chunk_index), -1) AS max_index FROM document_chunks WHERE document_id = ?'
          )
          .bind(docId)
          .first<{ cnt: number; max_index: number }>();
        return json({
          status: existing.status,
          receivedChunks: count?.cnt ?? 0,
          maxChunkIndex: count?.max_index ?? -1,
        });
      }

      if (sub === 'chunks' && method === 'POST') {
        const body = await readJson<{ chunks?: ChunkInput[] }>(req);
        const chunks = Array.isArray(body?.chunks) ? body.chunks : null;
        if (!chunks || chunks.length === 0 || chunks.length > MAX_CHUNKS_PER_BATCH) {
          return json({ error: `Mỗi lô tối đa ${MAX_CHUNKS_PER_BATCH} đoạn văn bản.` }, 400);
        }
        for (const c of chunks) {
          if (
            !Number.isInteger(c.index) || c.index < 0 || c.index > 100000 ||
            typeof c.content !== 'string' || c.content.length === 0 || c.content.length > 4000 ||
            typeof c.normalized !== 'string' || c.normalized.length > 4000
          ) {
            return json({ error: 'Đoạn văn bản trong lô không hợp lệ.' }, 400);
          }
        }
        await insertChunks(env.DB, docId, chunks);
        const count = await env.DB
          .prepare('SELECT COUNT(*) AS cnt FROM document_chunks WHERE document_id = ?')
          .bind(docId)
          .first<{ cnt: number }>();
        return json({ received: chunks.length, totalChunks: count?.cnt ?? 0 });
      }

      if (sub === 'drugs' && method === 'POST') {
        const body = await readJson<{ entries?: DrugInput[] }>(req);
        const entries = Array.isArray(body?.entries) ? body.entries : null;
        if (!entries || entries.length > MAX_DRUGS_PER_BATCH) {
          return json({ error: `Mỗi lô tối đa ${MAX_DRUGS_PER_BATCH} tên thuốc.` }, 400);
        }
        await insertDrugs(
          env.DB,
          docId,
          entries.filter((e) => e && typeof e.name === 'string' && typeof e.normName === 'string')
        );
        return json({ received: entries.length });
      }

      if (sub === 'finalize' && method === 'POST') {
        const body = await readJson<{
          chunkCount?: unknown;
          charCount?: unknown;
          isActive?: unknown;
          driveFileId?: unknown;
          driveUrl?: unknown;
        }>(req);
        const count = await env.DB
          .prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(content)), 0) AS chars FROM document_chunks WHERE document_id = ?')
          .bind(docId)
          .first<{ cnt: number; chars: number }>();
        const actualChunks = count?.cnt ?? 0;
        if (actualChunks === 0) {
          return json({ error: 'Chưa nhận được đoạn văn bản nào. Vui lòng tải lại tệp.' }, 400);
        }
        if (typeof body?.chunkCount === 'number' && body.chunkCount !== actualChunks) {
          return json(
            { error: `Nạp chưa đủ đoạn văn bản (${actualChunks}/${body.chunkCount}). Vui lòng thử tải lại.` },
            409
          );
        }
        const isActive = body?.isActive === false ? 0 : 1;
        // Link file goc tren Google Drive cua quan tri (trinh duyet tu tai len,
        // Worker chi luu ma/link). Gui null = xoa link cu; khong gui = giu nguyen.
        const hasDriveField =
          !!body && ('driveFileId' in body || 'driveUrl' in body);
        const driveFileId = hasDriveField
          ? typeof body?.driveFileId === 'string' && body.driveFileId.trim()
            ? body.driveFileId.trim().slice(0, 128)
            : null
          : existing.drive_file_id;
        const driveUrlRaw =
          hasDriveField && typeof body?.driveUrl === 'string' ? body.driveUrl.trim() : null;
        if (
          driveUrlRaw &&
          !/^https:\/\/(drive|docs)\.google\.com\//.test(driveUrlRaw)
        ) {
          return json({ error: 'Đường dẫn file gốc Google Drive không hợp lệ.' }, 400);
        }
        const driveUrl = hasDriveField ? driveUrlRaw?.slice(0, 512) ?? null : existing.drive_url;
        await env.DB.prepare(
          `UPDATE documents SET status = 'ready', is_active = ?, chunk_count = ?, char_count = ?,
             drive_file_id = ?, drive_url = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind(
            isActive,
            actualChunks,
            typeof body?.charCount === 'number' ? Math.floor(body.charCount) : (count?.chars ?? 0),
            driveFileId,
            driveUrl,
            now,
            docId
          )
          .run();
        const row = await getDocumentRow(env.DB, docId);
        return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) });
      }


      if (sub === 'toggle' && method === 'PATCH') {
        await env.DB.prepare('UPDATE documents SET is_active = ?, updated_at = ? WHERE id = ?')
          .bind(existing.is_active === 1 ? 0 : 1, now, docId)
          .run();
        const row = await getDocumentRow(env.DB, docId);
        return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) });
      }

      if (!sub && method === 'PUT') {
        const body = await readJson<{
          title?: unknown;
          content?: unknown;
          sourceType?: unknown;
          isActive?: unknown;
          mode?: unknown;
          fileName?: unknown;
          pageCount?: unknown;
          drugEntries?: DrugInput[];
        }>(req);
        if (!body) return json({ error: 'Dữ liệu gửi lên không hợp lệ hoặc quá lớn.' }, 400);
        const title =
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim().slice(0, 160)
            : existing.title;
        const fileName = typeof body.fileName === 'string' ? body.fileName.slice(0, 255) : existing.file_name;
        const sourceType = detectSourceType(body.sourceType ?? existing.source_type, fileName ?? undefined);

        if (body.mode === 'chunked') {
          // Thay noi dung: xoa doan/chi muc cu, cho trinh duyet gui lo moi roi finalize.
          await env.DB.batch([
            env.DB.prepare('DELETE FROM document_chunks WHERE document_id = ?').bind(docId),
            env.DB.prepare('DELETE FROM drug_entries WHERE document_id = ?').bind(docId),
            env.DB.prepare(
              `UPDATE documents SET title = ?, source_type = ?, file_name = ?, page_count = ?,
                 status = 'uploading', is_active = 0, chunk_count = 0, char_count = 0, updated_at = ?
               WHERE id = ?`
            ).bind(
              title, sourceType, fileName,
              typeof body.pageCount === 'number' ? Math.floor(body.pageCount) : existing.page_count,
              now, docId
            ),
          ]);
          const row = await getDocumentRow(env.DB, docId);
          return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) });
        }

        const isActive =
          typeof body.isActive === 'boolean' ? (body.isActive ? 1 : 0) : existing.is_active;
        if (typeof body.content === 'string') {
          const content = cleanExtractedText(body.content);
          if (content.length < 10) {
            return json({ error: 'Nội dung tài liệu cần có ít nhất 10 ký tự.' }, 400);
          }
          if (content.length > MAX_DIRECT_CONTENT_CHARS) {
            return json(
              { error: 'Nội dung quá dài để gửi một lần. Vui lòng tải lên bằng tệp để hệ thống nạp theo từng phần.' },
              413
            );
          }
          const chunks = chunkText(content);
          await env.DB.batch([
            env.DB.prepare('DELETE FROM document_chunks WHERE document_id = ?').bind(docId),
            env.DB.prepare('DELETE FROM drug_entries WHERE document_id = ?').bind(docId),
          ]);
          await insertChunks(env.DB, docId, chunks);
          if (Array.isArray(body.drugEntries)) {
            await insertDrugs(env.DB, docId, body.drugEntries.slice(0, MAX_DRUGS_PER_BATCH));
          }
          await env.DB.prepare(
            `UPDATE documents SET title = ?, source_type = ?, is_active = ?, status = 'ready',
               chunk_count = ?, char_count = ?, updated_at = ? WHERE id = ?`
          )
            .bind(title, sourceType, isActive, chunks.length, content.length, now, docId)
            .run();
        } else {
          await env.DB.prepare(
            'UPDATE documents SET title = ?, source_type = ?, is_active = ?, updated_at = ? WHERE id = ?'
          )
            .bind(title, sourceType, isActive, now, docId)
            .run();
        }
        const row = await getDocumentRow(env.DB, docId);
        return json({ document: row ? toMeta(row) : null, summary: await summaryWithIndexing(env) });
      }

      if (!sub && method === 'DELETE') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM document_chunks WHERE document_id = ?').bind(docId),
          env.DB.prepare('DELETE FROM drug_entries WHERE document_id = ?').bind(docId),
          env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(docId),
        ]);
        return json({ deleted: true, summary: await summaryWithIndexing(env) });
      }
    }
  }

  return json({ error: 'Không tìm thấy điểm cuối API.' }, 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const cors = corsHeaders(req, env);
      if (req.method === 'OPTIONS') {
        if (Object.keys(cors).length === 0 && req.headers.get('origin')) {
          return json({ error: 'Origin không được phép truy cập API.' }, 403);
        }
        return new Response(null, { status: 204, headers: cors });
      }
      try {
        const res = await handleApi(req, env, url);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      } catch (err) {
        console.error('Worker API error:', err instanceof Error ? err.message : err, err);
        const msg = err instanceof Error ? err.message : '';
        const isQuota = /quota|limit|exceeded|too many|rows written/i.test(msg);
        return json(
          {
            error: isQuota
              ? 'Kho dữ liệu miễn phí đã chạm giới hạn ghi trong ngày (nạp nhiều sách lớn liên tiếp). Vui lòng chờ hạn mức hồi lại (khoảng 7 giờ sáng giờ Việt Nam) rồi nạp/xóa tiếp; dữ liệu đã nạp vẫn an toàn.'
              : 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau ít phút.',
          },
          500,
          cors
        );
      }
    }
    // Giao dien tinh + SPA fallback (cau hinh assets trong wrangler.jsonc).
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    await runScheduledSourceCheck(env);
  },
};
