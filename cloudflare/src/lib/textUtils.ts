// Tien ich van ban dung chung cho trinh duyet (nap sach) va Worker (tra cuu).
// Port nguyen van tu server/db.ts cua ban Node de giu cung cach cat doan/chuan hoa.

export function normalizeVietnamese(input: string): string {
  return input
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface TextChunk {
  index: number;
  content: string;
  normalized: string;
  pageStart?: number;
}

/**
 * Cat van ban thanh cac doan ~1100 ky tu, chong lan 160 ky tu (giong ban Node).
 * pages: neu co (PDF), moi phan tu la van ban 1 trang; giu pageStart cho trich dan.
 */
export function chunkPages(
  pages: string[],
  startPage = 1,
  maxChars = 1100,
  overlapChars = 160
): TextChunk[] {
  const chunks: TextChunk[] = [];
  let buffer = '';
  let bufferPage: number | undefined;

  const push = (piece: string, page?: number) => {
    const trimmed = piece.trim();
    if (!trimmed) return;
    chunks.push({
      index: chunks.length,
      content: trimmed,
      normalized: normalizeVietnamese(trimmed),
      pageStart: page,
    });
  };

  pages.forEach((rawPage, pageIdx) => {
    const pageNo = startPage + pageIdx;
    const cleaned = cleanExtractedText(rawPage);
    if (!cleaned) return;
    const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

    for (const para of paragraphs) {
      if (para.length > maxChars) {
        if (buffer) {
          push(buffer, bufferPage);
          buffer = '';
          bufferPage = undefined;
        }
        let start = 0;
        while (start < para.length) {
          let end = Math.min(start + maxChars, para.length);
          if (end < para.length) {
            const lastBreak = Math.max(
              para.lastIndexOf('\n', end),
              para.lastIndexOf('. ', end),
              para.lastIndexOf('; ', end),
              para.lastIndexOf(' ', end)
            );
            if (lastBreak > start + Math.floor(maxChars * 0.5)) end = lastBreak + 1;
          }
          push(para.slice(start, end), pageNo);
          if (end >= para.length) break;
          start = Math.max(start + 1, end - overlapChars);
        }
        continue;
      }
      const candidate = buffer ? `${buffer}\n\n${para}` : para;
      if (candidate.length <= maxChars) {
        if (!buffer) bufferPage = pageNo;
        buffer = candidate;
      } else {
        push(buffer, bufferPage);
        const tail = buffer.slice(-overlapChars).trim();
        buffer = tail ? `${tail}\n\n${para}` : para;
        bufferPage = pageNo;
        if (buffer.length > maxChars) buffer = para;
      }
    }
  });

  if (buffer) push(buffer, bufferPage);
  return chunks;
}

export function chunkText(text: string): TextChunk[] {
  return chunkPages([text]);
}

const STOP_WORDS = new Set([
  'la','gi','cua','cho','ve','nhu','the','nao','bao','nhieu','co','duoc','khong','cac',
  'nhung','trong','va','hoac','toi','muon','hoi','biet','voi','khi','can','phai','hay',
  'mot','nay','kia','do','de','tu','den','tai','o','ra','vao','thi','ma','neu','bi','sao',
  'what','is','the','for','of','in','and','to','how','much','many','can','do','does',
]);

const FRAMING_TERMS = new Set([
  'quy','trinh','dieu','tri','thuoc','lieu','luong','theo','sach','tai','huong','dan',
  'benh','cach','dung','su','phac','do','meo','tren','trang','chuong','muc','phan','bai',
  'buoc','gom','xin','vi','du','tinh','chung','phuong','phap','van','de','chi','tiet',
  'cu','the','thong','tin','chuyen','khao','hoat','chat','tham',
]);

export interface SearchTerms {
  specificRaw: string[];
  specificNorm: string[];
  allNorm: string[];
  bigrams: string[];
}

export function extractSearchTerms(question: string): SearchTerms {
  const cleanedRaw = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length >= 2);

  const allRaw: string[] = [];
  const allNorm: string[] = [];
  const specificRaw: string[] = [];
  const specificNorm: string[] = [];
  const seenAll = new Set<string>();
  const seenSpecific = new Set<string>();

  for (const term of cleanedRaw) {
    const norm = normalizeVietnamese(term);
    if (norm.length < 2 || STOP_WORDS.has(norm)) continue;
    if (!seenAll.has(norm)) {
      seenAll.add(norm);
      allRaw.push(term);
      allNorm.push(norm);
    }
    if (!FRAMING_TERMS.has(norm) && !seenSpecific.has(norm)) {
      seenSpecific.add(norm);
      specificRaw.push(term);
      specificNorm.push(norm);
    }
  }
  if (allNorm.length === 0) {
    for (const term of cleanedRaw) {
      const norm = normalizeVietnamese(term);
      if (norm.length >= 2 && !seenAll.has(norm)) {
        seenAll.add(norm);
        allRaw.push(term);
        allNorm.push(norm);
      }
    }
  }
  const primaryList = specificNorm.length > 0 ? specificNorm : allNorm;
  const bigrams: string[] = [];
  for (let i = 0; i < primaryList.length - 1; i++) {
    const pair = `${primaryList[i]} ${primaryList[i + 1]}`;
    if (pair.length >= 5) bigrams.push(pair);
  }
  return {
    specificRaw: (specificRaw.length > 0 ? specificRaw : allRaw).slice(0, 10),
    specificNorm: primaryList.slice(0, 10),
    allNorm: allNorm.slice(0, 14),
    bigrams: bigrams.slice(0, 8),
  };
}

export function normalizeDrugString(input: string): string {
  return normalizeVietnamese(input)
    .replace(/[*]+/g, '')
    .replace(/[/,+_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function toDrugSkeleton(norm: string): string {
  return norm
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/ae/g, 'e')
    .replace(/oe/g, 'e')
    .replace(/y/g, 'i')
    .replace(/qu/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/\s+/g, '');
}
