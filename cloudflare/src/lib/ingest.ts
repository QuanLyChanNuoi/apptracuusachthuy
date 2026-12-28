// Nap tai lieu len Cloudflare: boc van ban ngay trong trinh duyet quan tri
// (PDF bang pdfjs-dist), cat doan + trich chi muc thuoc tai may quan tri,
// roi gui theo lo nho len Worker/D1. Tep goc luu vao Google Drive cua quan tri
// (thu muc TraCuuSachThuY, tu trinh duyet) thay cho R2 (kich hoat R2 doi the).
// Cach nay tranh viec boc PDF tren Worker (Workers Free chi co 10ms CPU/request).
import { apiUrl } from './api';
import { extractDrugEntries } from './drugExtract';
import { uploadFileToDrive } from './drive';
import { getGoogleDriveAccessToken } from './firebase';
import { chunkPages, chunkText, cleanExtractedText, type TextChunk } from './textUtils';

export type IngestSourceType = 'pdf' | 'txt' | 'md' | 'text';

export interface IngestProgress {
  stage: 'extract' | 'upload-drive' | 'upload-chunks' | 'upload-drugs' | 'finalize' | 'done';
  message: string;
  /** 0..100 */
  percent: number;
}

export interface IngestResultDoc {
  id: string;
  title: string;
  sourceType: IngestSourceType;
  isActive: boolean;
  chunkCount: number;
  charCount: number;
  driveFileId?: string | null;
  driveUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

// Sach tren 100 MB duoc he thong tu tach: doc file theo tung khuc (range)
// va boc chu tung phan 200 trang, khong nap ca file vao bo nho trinh duyet.
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const CHUNKS_PER_BATCH = 40;
const DRUGS_PER_BATCH = 150;

export function detectFileType(file: File): 'pdf' | 'txt' | 'md' | null {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (lower.endsWith('.md') || file.type === 'text/markdown') return 'md';
  if (lower.endsWith('.txt') || file.type === 'text/plain') return 'txt';
  return null;
}

/** So trang moi phan khi tu dong tach sach lon de boc chu. */
export const PDF_PAGES_PER_PART = 200;

/**
 * Boc van ban PDF theo tung phan (tu dong tach sach lon, admin khong phai
 * tach thu cong): moi phan 200 trang boc xong cat doan ngay roi giai phong
 * bo nho, tranh dung tab voi sach gan 100 MB.
 */
export async function extractPdfInParts(
  file: File,
  onProgress: ((p: IngestProgress) => void) | undefined,
  onPart: (chunks: TextChunk[], partCharCount: number) => void
): Promise<{ pageCount: number; charCount: number }> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  let pdf;
  try {
    if (file.size > 100 * 1024 * 1024) {
      // File lon: doc theo tung khuc tu dia, khong nap ca file vao RAM.
      class FileRangeTransport extends pdfjs.PDFDataRangeTransport {
        constructor(private blob: File) {
          super(blob.size, null, false, blob.name);
        }
        override requestDataRange(begin: number, end: number): void {
          void this.blob
            .slice(begin, end)
            .arrayBuffer()
            .then((buf) => this.onDataRange(begin, new Uint8Array(buf)))
            .catch(() => this.onDataRange(begin, null));
        }
      }
      pdf = await pdfjs.getDocument({ range: new FileRangeTransport(file), rangeChunkSize: 1024 * 1024 }).promise;
    } else {
      const data = new Uint8Array(await file.arrayBuffer());
      pdf = await pdfjs.getDocument({ data }).promise;
    }
  } catch {
    throw new Error(
      'Không mở được tệp PDF này (tệp có thể bị hỏng hoặc có mật khẩu). Vui lòng kiểm tra lại tệp.'
    );
  }
  const totalParts = Math.ceil(pdf.numPages / PDF_PAGES_PER_PART);
  let charCount = 0;
  for (let part = 0; part < totalParts; part++) {
    const start = part * PDF_PAGES_PER_PART + 1;
    const end = Math.min(pdf.numPages, start + PDF_PAGES_PER_PART - 1);
    const pages: string[] = [];
    for (let i = start; i <= end; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      let text = '';
      let lastY: number | null = null;
      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) text += '\n';
        text += item.str;
        if (item.hasEOL) text += '\n';
        else text += ' ';
        lastY = y;
      }
      pages.push(cleanExtractedText(text));
      page.cleanup();
    }
    const partChars = pages.reduce((sum, p) => sum + p.length, 0);
    charCount += partChars;
    onPart(chunkPages(pages, start), partChars);
    onProgress?.({
      stage: 'extract',
      message:
        totalParts > 1
          ? `Sách lớn: hệ thống tự tách ${totalParts} phần, đã bóc phần ${part + 1}/${totalParts} (trang ${start}–${end}/${pdf.numPages})…`
          : `Đang bóc văn bản từ PDF: trang ${end}/${pdf.numPages}…`,
      percent: Math.round((end / pdf.numPages) * 40),
    });
    // Nhuong CPU cho giao dien giua cac phan, tranh dung tab.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const pageCount = pdf.numPages;
  await pdf.destroy();
  return { pageCount, charCount };
}

/** Boc van ban tung trang tu PDF ngay trong trinh duyet. */
export async function extractPdfPages(
  file: File,
  onProgress?: (p: IngestProgress) => void
): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const data = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data }).promise;
  } catch {
    throw new Error(
      'Không mở được tệp PDF này (tệp có thể bị hỏng hoặc có mật khẩu). Vui lòng kiểm tra lại tệp.'
    );
  }
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    let text = '';
    let lastY: number | null = null;
    for (const item of textContent.items) {
      if (!('str' in item)) continue;
      const y = Array.isArray(item.transform) ? item.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) text += '\n';
      text += item.str;
      if (item.hasEOL) text += '\n';
      else text += ' ';
      lastY = y;
    }
    pages.push(cleanExtractedText(text));
    if (onProgress && (i % 10 === 0 || i === pdf.numPages)) {
      onProgress({
        stage: 'extract',
        message: `Đang bóc văn bản từ PDF: trang ${i}/${pdf.numPages}…`,
        percent: Math.round((i / pdf.numPages) * 40),
      });
    }
  }
  await pdf.destroy();
  return pages;
}

async function apiJson<T>(
  path: string,
  headers: HeadersInit,
  init: RequestInit
): Promise<T> {
  const res = await fetch(apiUrl(path), { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Máy chủ báo lỗi. Vui lòng thử lại.');
  }
  return data;
}

export interface IngestParams {
  headers: HeadersInit;
  title: string;
  /** Tep goc (PDF/TXT/MD) hoac null neu dan van ban truc tiep. */
  file: File | null;
  /** Noi dung dan truc tiep (khi file = null). */
  textContent?: string;
  /** Neu co: thay noi dung tai lieu nay thay vi tao moi. */
  existingDocId?: string;
  /** Trang thai kich hoat sau khi nap xong (mac dinh true). */
  isActive?: boolean;
  /** Sach chon tu Drive: giu nguyen file goc tren Drive, khong tai len lai. */
  existingDriveFile?: { driveFileId: string; driveUrl: string };
  /** Nap tiep tai lieu do dang (cham han muc ghi D1): bo qua doan da nhan. */
  resumeDocId?: string;
  onProgress?: (p: IngestProgress) => void;
}

export async function ingestDocument(params: IngestParams): Promise<{
  document: IngestResultDoc;
  summary: unknown;
  /** Canh bao khong chan: sach da nap nhung tep goc chua luu duoc len Drive. */
  driveWarning?: string;
}> {
  const { headers, onProgress } = params;
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };

  let sourceType: IngestSourceType = 'text';
  let chunks: TextChunk[] = [];
  let pageCount: number | undefined;
  let charCount = 0;
  let driveAccessToken: string | null = null;
  let driveWarning: string | undefined;

  if (params.file) {
    const file = params.file;
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('Tệp tải lên vượt quá giới hạn 1 GB.');
    }
    const detected = detectFileType(file);
    if (!detected) {
      throw new Error('Chỉ hỗ trợ tải lên tệp định dạng PDF, TXT hoặc Markdown (.md).');
    }
    sourceType = detected;
    // Xin quyen Drive ngay luc nay (con cu chi bam nut cua quan tri, trinh
    // duyet khong chan popup); viec tai tep goc len Drive lam sau khi boc chu
    // thanh cong. Loi/tu choi quyen khong chan nap sach, chi canh bao.
    if (!params.existingDriveFile) {
      onProgress?.({
        stage: 'upload-drive',
        message: 'Đang xin quyền lưu file gốc lên Google Drive…',
        percent: 2,
      });
    }
    try {
      // Sach da o tren Drive thi khong xin quyen/tai len lai.
      driveAccessToken = params.existingDriveFile ? null : await getGoogleDriveAccessToken();
    } catch (err) {
      driveWarning =
        err instanceof Error
          ? err.message
          : 'Chưa xin được quyền Google Drive nên file gốc chưa được lưu lên Drive.';
    }
    onProgress?.({ stage: 'extract', message: 'Đang đọc tệp…', percent: 3 });
    if (detected === 'pdf') {
      // Sach lon duoc he thong tu tach tung phan 200 trang de boc chu,
      // admin chi can chon mot tep duy nhat, khong tach thu cong.
      const result = await extractPdfInParts(file, onProgress, (partChunks) => {
        for (const c of partChunks) chunks.push({ ...c, index: chunks.length });
      });
      pageCount = result.pageCount;
      charCount = result.charCount;
    } else {
      const text = cleanExtractedText(await file.text());
      charCount = text.length;
      chunks = chunkText(text);
    }
    if (charCount < 10 || chunks.length === 0) {
      // PDF scan anh khong co lop chu: bao ro, khong luu sach rong.
      throw new Error(
        detected === 'pdf'
          ? 'Tệp PDF này không có lớp chữ (có thể là PDF scan ảnh) nên hệ thống không bóc được nội dung và chưa lưu gì vào kho. Vui lòng OCR tệp trước (chuyển ảnh scan thành chữ) rồi tải lên lại, hoặc dán nội dung văn bản trực tiếp.'
          : 'Không trích xuất được nội dung văn bản từ tệp này (tệp có thể rỗng). Vui lòng kiểm tra lại hoặc dán nội dung văn bản trực tiếp.'
      );
    }
    if (detected === 'pdf' && pageCount && charCount / pageCount < 20) {
      throw new Error(
        'Tệp PDF này gần như không có lớp chữ (có thể là PDF scan ảnh) nên hệ thống chưa lưu gì vào kho. Vui lòng OCR tệp trước rồi tải lên lại.'
      );
    }
  } else {
    const text = cleanExtractedText(params.textContent ?? '');
    if (text.length < 10) throw new Error('Nội dung tài liệu cần có ít nhất 10 ký tự.');
    charCount = text.length;
    chunks = chunkText(text);
  }

  onProgress?.({
    stage: 'upload-chunks',
    message: `Đã bóc ${chunks.length} đoạn văn bản. Đang tạo bản ghi tài liệu…`,
    percent: 45,
  });

  // 1) Tao ban ghi cho (hoac dat lai tai lieu cu ve trang thai dang nap).
  let docId: string;
  let resumeFromIndex = 0;
  if (params.resumeDocId) {
    docId = params.resumeDocId;
    const progress = await apiJson<{ receivedChunks: number; maxChunkIndex: number }>(
      `/api/admin/documents/${encodeURIComponent(docId)}/progress`,
      jsonHeaders,
      { method: 'GET' }
    );
    resumeFromIndex = Math.max(0, progress.maxChunkIndex + 1);
    onProgress?.({
      stage: 'upload-chunks',
      message: `Nạp tiếp từ đoạn ${resumeFromIndex + 1}/${chunks.length} (đã có ${progress.receivedChunks} đoạn)…`,
      percent: 50,
    });
  } else if (params.existingDocId) {
    const data = await apiJson<{ document: IngestResultDoc }>(
      `/api/admin/documents/${encodeURIComponent(params.existingDocId)}`,
      jsonHeaders,
      {
        method: 'PUT',
        body: JSON.stringify({
          mode: 'chunked',
          title: params.title.trim() || undefined,
          sourceType,
          fileName: params.file?.name,
          pageCount,
        }),
      }
    );
    docId = data.document.id;
  } else {
    const data = await apiJson<{ document: IngestResultDoc }>(
      '/api/admin/documents',
      jsonHeaders,
      {
        method: 'POST',
        body: JSON.stringify({
          mode: 'chunked',
          title: params.title.trim(),
          sourceType,
          fileName: params.file?.name,
          pageCount,
        }),
      }
    );
    docId = data.document.id;
  }

  let driveFileId: string | null = params.existingDriveFile?.driveFileId ?? null;
  let driveUrl: string | null = params.existingDriveFile?.driveUrl ?? null;
  try {
    // 2) Luu tep goc len Google Drive cua quan tri (khong bat buoc cho tra
    // cuu; loi o day chi canh bao, sach van nap tiep).
    if (params.file && driveAccessToken) {
      onProgress?.({
        stage: 'upload-drive',
        message: 'Đang lưu file gốc lên Google Drive…',
        percent: 46,
      });
      try {
        const uploaded = await uploadFileToDrive(params.file, driveAccessToken, (percent) => {
          onProgress?.({
            stage: 'upload-drive',
            message: `Đang lưu file gốc lên Google Drive: ${percent}%…`,
            percent: 46 + Math.round(percent * 0.03),
          });
        });
        driveFileId = uploaded.id;
        driveUrl = uploaded.webViewLink;
      } catch (err) {
        driveWarning =
          err instanceof Error
            ? err.message
            : 'Không lưu được file gốc lên Google Drive. Sách vẫn nạp vào kho tra cứu bình thường.';
      }
    }

    // 3) Gui cac doan van ban theo lo (nap tiep thi bo qua doan da nhan).
    for (let start = resumeFromIndex; start < chunks.length; start += CHUNKS_PER_BATCH) {
      const batch = chunks.slice(start, start + CHUNKS_PER_BATCH);
      await apiJson(`/api/admin/documents/${encodeURIComponent(docId)}/chunks`, jsonHeaders, {
        method: 'POST',
        body: JSON.stringify({
          chunks: batch.map((c) => ({
            index: c.index,
            content: c.content,
            normalized: c.normalized,
            pageStart: c.pageStart,
          })),
        }),
      });
      const done = Math.min(chunks.length, start + CHUNKS_PER_BATCH);
      onProgress?.({
        stage: 'upload-chunks',
        message: `Đang nạp đoạn văn bản: ${done}/${chunks.length}…`,
        percent: 50 + Math.round((done / chunks.length) * 35),
      });
    }

    // 4) Chi muc ten thuoc (trich tai trinh duyet) gui theo lo.
    onProgress?.({ stage: 'upload-drugs', message: 'Đang lập chỉ mục tên thuốc…', percent: 88 });
    const drugEntries = extractDrugEntries(chunks.map((c) => c.content));
    for (let start = 0; start < drugEntries.length; start += DRUGS_PER_BATCH) {
      await apiJson(`/api/admin/documents/${encodeURIComponent(docId)}/drugs`, jsonHeaders, {
        method: 'POST',
        body: JSON.stringify({ entries: drugEntries.slice(start, start + DRUGS_PER_BATCH) }),
      });
    }

    // 5) Hoan tat: kich hoat tai lieu.
    onProgress?.({ stage: 'finalize', message: 'Đang hoàn tất nạp tài liệu…', percent: 96 });
    const finalData = await apiJson<{ document: IngestResultDoc; summary: unknown }>(
      `/api/admin/documents/${encodeURIComponent(docId)}/finalize`,
      jsonHeaders,
      {
        method: 'POST',
        body: JSON.stringify({
          chunkCount: chunks.length,
          charCount,
          isActive: params.isActive !== false,
          driveFileId,
          driveUrl,
        }),
      }
    );
    onProgress?.({ stage: 'done', message: 'Đã nạp xong tài liệu.', percent: 100 });
    return { ...finalData, ...(driveWarning ? { driveWarning } : {}) };
  } catch (err) {
    // Nap loi giua chung: xoa ban ghi cho de kho khong con tai lieu nap do dang
    // (chi khi tao moi; tai lieu cu dang thay the thi giu lai de quan tri thu lai).
    const quotaPaused =
      err instanceof Error && /hạn mức|quota|rows written/i.test(err.message);
    if (!params.existingDocId && !params.resumeDocId && !quotaPaused) {
      try {
        await fetch(apiUrl(`/api/admin/documents/${encodeURIComponent(docId)}`), {
          method: 'DELETE',
          headers,
        });
      } catch {
        // Bo qua loi don dep.
      }
    }
    if (quotaPaused) {
      throw new Error(
        `Đã tạm dừng nạp do chạm hạn mức ghi trong ngày. Phần đã nạp được giữ lại (mã tài liệu ${docId}); sau 7 giờ sáng, chọn lại đúng file này và bấm "Nạp tiếp sách dở dang" để nạp tiếp, không phải nạp lại từ đầu.`
      );
    }
    throw err instanceof Error
      ? err
      : new Error('Không thể nạp tài liệu. Vui lòng kiểm tra kết nối và thử lại.');
  }
}
