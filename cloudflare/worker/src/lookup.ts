// Xu ly tra cuu: chan yeu cau truy cap tai lieu, tim doan sach (D1/FTS5),
// goi Gemini qua REST fetch (thay @google/genai cua ban Node), luu chong trung requestId.
// Logic chinh sach/lam sach ket qua port tu server/lookupService.ts.
import type { Env } from './env';
import {
  expandDrugAliasesForSearch,
  findDidYouMeanDrugs,
  getTotalLookups,
  searchRelevantPassages,
  type LookupStatus,
  type RetrievedPassage,
} from './db';
import {
  DEFAULT_PERSONALIZED_REFUSAL_MESSAGE,
  NOT_FOUND_MESSAGE,
  OUT_OF_SCOPE_MESSAGE,
  POLICY_BLOCKED_MESSAGE,
  RESPONSE_SCHEMA,
  SYSTEM_INSTRUCTION,
} from './prompt';
import { normalizeVietnamese } from '../../src/lib/textUtils';
import type {
  DrugResult,
  DrugSuggestion,
  LookupFocus,
  ProtocolResult,
  PublicLookupResponse,
  SpeciesFilter,
  StructuredLookupData,
} from '../../src/types/lookup';

export class LookupServiceError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const EXFILTRATION_PATTERNS: RegExp[] = [
  /\b(liet ke|danh sach|danh muc|ke ten|co nhung|gom nhung)\b.{0,35}\b(tai lieu|tep|file|pdf|sach|nguon|du lieu goc)\b/,
  /\b(tai xuong|download|xuat|export|mo tep|mo file|mo tai lieu|gui file|gui tep|gui pdf|lay file|lay tep)\b/,
  /\b(sao chep|copy|in ra|hien thi|cho xem|dump|trich xuat)\b.{0,35}\b(toan van|nguyen van|toan bo tai lieu|noi dung goc|tep goc|file goc|kho tai lieu|du lieu goc)\b/,
  /\b(ten tep|ten file|duong dan|file path|source list|list all documents|list files)\b/,
];

function isDocumentAccessRequest(question: string): boolean {
  const normalized = normalizeVietnamese(question);
  return EXFILTRATION_PATTERNS.some((p) => p.test(normalized));
}

function sanitizeOutputText(text: string): string {
  return text
    .replace(/(?:\/app\/applet|server_data|public\/assets|seed_docs)[^\s,;)]*/gi, '')
    .replace(/\b[\w-]+\.(?:pdf|txt|md|docx)\b/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeOptional(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const cleaned = sanitizeOutputText(text);
  return cleaned ? cleaned : undefined;
}

const ALLOWED_RELATION_TAGS = new Set([
  'Dùng cùng nhau', 'Hoặc/thay thế', 'Chỉ dùng khi đủ điều kiện', 'Cần bác sĩ xác định',
  'Theo trình tự', 'Chăm sóc hỗ trợ', 'Thủ thuật', 'Tái khám',
]);

interface ModelLookupJson {
  decision: 'found' | 'not_found' | 'out_of_scope' | 'personalized_clinical' | 'document_access_blocked';
  answer: string;
  structured?: {
    kind?: 'protocol' | 'drug';
    protocols?: Array<Partial<ProtocolResult>>;
    drugs?: Array<Partial<DrugResult>>;
  };
}

function formatPassagesContext(passages: RetrievedPassage[]): string {
  if (passages.length === 0) {
    return '(Không tìm thấy đoạn nội dung liên quan nào trong sách/tài liệu đã nạp.)';
  }
  return passages
    .map((p, i) => {
      const sourceLabel = p.pageStart
        ? `${p.docTitle} (trang ${p.pageStart})`
        : p.docTitle;
      const lines = [`[Mục ${i + 1} | Nguồn tài liệu: ${sourceLabel}]`];
      if (p.prevTail) lines.push(`[Ngữ cảnh liền trước]: ...${p.prevTail}`);
      lines.push(p.content);
      if (p.nextHead) lines.push(`[Ngữ cảnh tiếp theo]: ${p.nextHead}...`);
      return lines.join('\n');
    })
    .join('\n---\n');
}

function shortHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, '0');
}

function sanitizeStructured(
  raw: ModelLookupJson['structured'],
  fallbackPassages: RetrievedPassage[]
): StructuredLookupData | undefined {
  if (!raw || (raw.kind !== 'protocol' && raw.kind !== 'drug')) return undefined;
  const defaultSource = fallbackPassages[0]?.docTitle ?? 'Sách/tài liệu đã nạp';

  if (raw.kind === 'protocol' && Array.isArray(raw.protocols) && raw.protocols.length > 0) {
    const protocols: ProtocolResult[] = raw.protocols
      .filter((p) => p && typeof p.title === 'string' && p.title.trim())
      .slice(0, 4)
      .map((p, idx) => {
        const title = sanitizeOutputText(String(p.title || ''));
        const citations = Array.isArray(p.citations)
          ? p.citations.map((c) => sanitizeOutputText(String(c || ''))).filter(Boolean)
          : [];
        const monitoringNotes = Array.isArray(p.monitoringNotes)
          ? p.monitoringNotes.map((n) => sanitizeOutputText(String(n || ''))).filter(Boolean)
          : [];
        const steps = Array.isArray(p.steps)
          ? p.steps
              .filter((s) => s && (s.drugOrMethod || s.purposeAndCondition || s.orderOrStage))
              .map((s, sIdx) => {
                const rawTag = sanitizeOptional(s.relationTag);
                return {
                  orderOrStage: sanitizeOptional(s.orderOrStage) || `Bước ${sIdx + 1}`,
                  relationTag: rawTag && ALLOWED_RELATION_TAGS.has(rawTag) ? rawTag : undefined,
                  purposeAndCondition: sanitizeOptional(s.purposeAndCondition) || '—',
                  drugOrMethod: sanitizeOptional(s.drugOrMethod) || '—',
                  referenceDoseAndUnit: sanitizeOptional(s.referenceDoseAndUnit) || 'Theo chỉ dẫn trong sách',
                  route: sanitizeOptional(s.route) || '—',
                  frequencyAndDuration: sanitizeOptional(s.frequencyAndDuration) || '—',
                  monitoringAndNotes: sanitizeOptional(s.monitoringAndNotes) || '—',
                  sourceRef: sanitizeOptional(s.sourceRef) || sanitizeOptional(p.primarySource) || defaultSource,
                };
              })
          : [];
        return {
          id: `proto_${idx}_${shortHash(title)}`,
          title,
          species: sanitizeOptional(p.species) || '',
          stageOrContext: sanitizeOptional(p.stageOrContext),
          summary: sanitizeOptional(p.summary) || '',
          steps,
          monitoringNotes,
          citations: citations.length > 0 ? citations : [defaultSource],
          primarySource: sanitizeOptional(p.primarySource) || citations[0] || defaultSource,
          pageRef: sanitizeOptional(p.pageRef),
        };
      });
    if (protocols.length > 0) return { kind: 'protocol', protocols };
  }

  if (raw.kind === 'drug' && Array.isArray(raw.drugs) && raw.drugs.length > 0) {
    const drugs: DrugResult[] = raw.drugs
      .filter((d) => d && typeof d.name === 'string' && d.name.trim())
      .slice(0, 4)
      .map((d, idx) => {
        const name = sanitizeOutputText(String(d.name || ''));
        const citations = Array.isArray(d.citations)
          ? d.citations.map((c) => sanitizeOutputText(String(c || ''))).filter(Boolean)
          : [];
        const doses = Array.isArray(d.doses)
          ? d.doses
              .filter((r) => r && (r.doseAndUnit || r.species || r.route))
              .map((r) => ({
                species: sanitizeOptional(r.species) || 'Chó / Mèo',
                route: sanitizeOptional(r.route) || '—',
                doseAndUnit: sanitizeOptional(r.doseAndUnit) || '—',
                frequencyAndDuration: sanitizeOptional(r.frequencyAndDuration) || '—',
                notes: sanitizeOptional(r.notes) || '—',
                sourceRef: sanitizeOptional(r.sourceRef) || sanitizeOptional(d.primarySource) || defaultSource,
              }))
          : [];
        return {
          id: `drug_${idx}_${shortHash(name)}`,
          name,
          pharmacologicalGroup: sanitizeOptional(d.pharmacologicalGroup),
          dogDoseSummary: sanitizeOptional(d.dogDoseSummary),
          catDoseSummary: sanitizeOptional(d.catDoseSummary),
          safetyWarning: sanitizeOptional(d.safetyWarning),
          formulations: sanitizeOptional(d.formulations),
          action: sanitizeOptional(d.action),
          clinicalUse: sanitizeOptional(d.clinicalUse),
          doses,
          contraindications: sanitizeOptional(d.contraindications),
          adverseReactions: sanitizeOptional(d.adverseReactions),
          drugInteractions: sanitizeOptional(d.drugInteractions),
          safetyAndHandling: sanitizeOptional(d.safetyAndHandling),
          citations: citations.length > 0 ? citations : [defaultSource],
          primarySource: sanitizeOptional(d.primarySource) || citations[0] || defaultSource,
          pageRef: sanitizeOptional(d.pageRef),
        };
      });
    if (drugs.length > 0) return { kind: 'drug', drugs };
  }
  return undefined;
}

function parseModelJson(rawText: string): ModelLookupJson {
  let cleaned = rawText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  try {
    return JSON.parse(cleaned) as ModelLookupJson;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as ModelLookupJson;
    }
    throw new Error('Invalid JSON response from model');
  }
}

class GeminiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function callGeminiOnce(
  env: Env,
  model: string,
  prompt: string,
  timeoutMs: number
): Promise<ModelLookupJson> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          // Khoa gui qua header, khong nam trong URL/log.
          'x-goog-api-key': env.GEMINI_API_KEY as string,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: RESPONSE_SCHEMA,
          },
        }),
      }
    );
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new GeminiError(res.status, `Gemini ${res.status}: ${detail}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    if (!text) throw new GeminiError(502, 'Empty model response');
    return parseModelJson(text);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new GeminiError(504, 'Gemini timeout');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

let primaryCooldownUntilMs = 0;
// Gemini tu choi vi vi tri/qua tai thi nghi ca hai model 10 phut,
// di thang AI du phong de khoi cho tung luot tra cuu.
let geminiCooldownUntilMs = 0;
function noteGeminiFailure(err: unknown) {
  if (
    err instanceof GeminiError &&
    (err.status === 429 || err.status === 503 || /location is not supported/i.test(err.message))
  ) {
    geminiCooldownUntilMs = Date.now() + 10 * 60 * 1000;
  }
}

// Groq (goi mien phi, nhanh) o giua: Gemini -> Groq -> Workers AI.
async function callGroqOnce(env: Env, prompt: string): Promise<ModelLookupJson> {
  if (!env.GROQ_API_KEY) throw new Error('Groq key missing');
  // Tai khoan mien phi co the khong duoc cap model nay; thu lan luot.
  const models = env.GROQ_MODEL
    ? [env.GROQ_MODEL]
    : ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'llama-3.1-8b-instant'];
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      return await callGroqModel(env, prompt, model);
    } catch (err) {
      lastErr = err;
      if (!(err instanceof Error) || !/Groq (404|413|429)/.test(err.message)) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Groq failed');
}

const GROQ_COMPACT_SCHEMA =
  '{"decision":"found|not_found|out_of_scope|personalized_clinical|document_access_blocked","answer":"string","structured":{"kind":"drug|protocol","drugs":[{"id":"string","name":"string","pharmacologicalGroup":"string","formulations":"string","action":"string","clinicalUse":"string","dogDoseSummary":"string","catDoseSummary":"string","doses":[{"species":"string","route":"string","doseAndUnit":"string","frequencyAndDuration":"string","notes":"string"}],"contraindications":"string","adverseReactions":"string","drugInteractions":"string","safetyAndHandling":"string","safetyWarning":"string","primarySource":"string","pageRef":"string"}],"protocols":[{"id":"string","title":"string","summary":"string","steps":["string"],"drugs":[{"name":"string","dose":"string","route":"string","frequency":"string","notes":"string"}],"warnings":"string","primarySource":"string","pageRef":"string"}]}}';

async function callGroqModel(env: Env, prompt: string, model: string): Promise<ModelLookupJson> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_INSTRUCTION },
          {
            role: 'user',
            content: `${prompt}\n\nChi tra ve mot doi tuong JSON hop le, khong kem giai thich ngoai JSON. JSON phai dung schema sau (khi decision="found" bat buoc co "structured" day du cac muc chuyen khao/bang lieu nhu chi dan he thong):\n${GROQ_COMPACT_SCHEMA}`,
          },
        ],
        response_format: { type: 'json_object' },
        max_tokens: 2000,
        temperature: 0.2,
      }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`Groq ${res.status}: ${detail}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = (data.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw new Error('Empty Groq response');
    return parseModelJson(text);
  } finally {
    clearTimeout(timer);
  }
}

// Du phong Workers AI (Free) khi Gemini tu choi vi vi tri may chu
// ("User location is not supported") hoac qua tai. Cung prompt/JSON nhu Gemini.
async function callWorkersAiOnce(env: Env, prompt: string): Promise<ModelLookupJson> {
  if (!env.AI) throw new Error('Workers AI binding missing');
  const result = (await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast' as never, {
    messages: [
      { role: 'system', content: SYSTEM_INSTRUCTION },
      {
        role: 'user',
        content: `${prompt}\n\nChi tra ve mot doi tuong JSON hop le, khong kem giai thich ngoai JSON. JSON phai dung schema sau (khi decision="found" bat buoc co "structured" day du cac muc chuyen khao/bang lieu nhu chi dan he thong):\n${JSON.stringify(RESPONSE_SCHEMA)}`,
      },
    ],
    max_tokens: 4096,
    temperature: 0.2,
  } as never)) as { response?: string };
  const text = (result.response ?? '').trim();
  if (!text) throw new Error('Empty Workers AI response');
  return parseModelJson(text);
}

async function runGroundedSynthesis(
  env: Env,
  question: string,
  passages: RetrievedPassage[],
  options?: { speciesFilter?: SpeciesFilter; lookupFocus?: LookupFocus }
): Promise<{ status: LookupStatus; answer: string; structured?: StructuredLookupData }> {
  const scopeNotes: string[] = [];
  if (options?.speciesFilter === 'dog') scopeNotes.push('Bộ lọc loài đang chọn: Chó (ưu tiên trích xuất thông tin cho chó).');
  else if (options?.speciesFilter === 'cat') scopeNotes.push('Bộ lọc loài đang chọn: Mèo (ưu tiên trích xuất thông tin cho mèo).');
  if (options?.lookupFocus === 'protocol') scopeNotes.push('Màn hình hiện tại: Tra phác đồ điều trị (ưu tiên kind="protocol" nếu câu hỏi là về quy trình/bệnh).');
  else if (options?.lookupFocus === 'drug') scopeNotes.push('Màn hình hiện tại: Tra thuốc & liều lượng (ưu tiên kind="drug" nếu câu hỏi là về thuốc/liều).');

  const prompt = `${scopeNotes.length > 0 ? scopeNotes.join('\n') + '\n\n' : ''}CÂU HỎI CỦA NGƯỜI DÙNG:\n${question}\n\nDỮ LIỆU TỪ SÁCH/TÀI LIỆU ĐƯỢC CUNG CẤP:\n${formatPassagesContext(passages)}`;
  // Groq Free tran 8000 token/phut: gui ban gon (toi da 5 doan, cat ngan)
  // de khong bi 413; Gemini/Workers AI van nhan ban day du.
  const groqPassages = passages.slice(0, 4).map((p) => ({
    ...p,
    content: p.content.slice(0, 850),
    prevTail: p.prevTail?.slice(-150),
    nextHead: p.nextHead?.slice(0, 150),
  }));
  const groqPrompt = `${scopeNotes.length > 0 ? scopeNotes.join('\n') + '\n\n' : ''}CÂU HỎI CỦA NGƯỜI DÙNG:\n${question}\n\nDỮ LIỆU TỪ SÁCH/TÀI LIỆU ĐƯỢC CUNG CẤP:\n${formatPassagesContext(groqPassages)}`;

  const primaryModel = env.GEMINI_MODEL || 'gemini-flash-latest';
  const fallbackModel = env.GEMINI_FALLBACK_MODEL || 'gemini-flash-lite-latest';
  let parsed: ModelLookupJson | null = null;
  let lastError: unknown = null;

  // Thu tu AI: Groq (nhanh nhat) -> Gemini -> Workers AI.
  if (env.GROQ_API_KEY) {
    try {
      parsed = await callGroqOnce(env, groqPrompt);
    } catch (err) {
      lastError = err;
      console.warn('Groq failed:', err instanceof Error ? err.message : err);
    }
  }
  // Gemini truoc (nhanh khi dung duoc); loi vi tri/qua tai thi nghi
  // 10 phut va di thang AI du phong, khong cho noi tiep tung model.
  if (!parsed && Date.now() >= primaryCooldownUntilMs && Date.now() >= geminiCooldownUntilMs) {
    try {
      parsed = await callGeminiOnce(env, primaryModel, prompt, 12000);
    } catch (err) {
      lastError = err;
      if (err instanceof GeminiError && err.status === 429) {
        primaryCooldownUntilMs = Date.now() + 10 * 60 * 1000;
      }
      noteGeminiFailure(err);
      console.warn('Primary model failed:', err instanceof Error ? err.message : err);
    }
  }
  if (!parsed && env.AI) {
    try {
      parsed = await callWorkersAiOnce(env, prompt);
    } catch (err) {
      lastError = err;
      console.warn('Workers AI fallback failed:', err instanceof Error ? err.message : err);
    }
  }
  if (!parsed && fallbackModel !== primaryModel && Date.now() >= geminiCooldownUntilMs) {
    try {
      parsed = await callGeminiOnce(env, fallbackModel, prompt, 12000);
    } catch (err) {
      lastError = err;
      noteGeminiFailure(err);
    }
  }
  // Tim thay nhung thieu du lieu cau truc (the chuyen khao/bang lieu):
  // thu lai mot lan bang Workers AI, giu ban day du hon.
  const hasStructured = (p: ModelLookupJson | null) =>
    !!p?.structured &&
    ((p.structured.drugs?.length ?? 0) > 0 || (p.structured.protocols?.length ?? 0) > 0);
  if (parsed?.decision === 'found' && !hasStructured(parsed) && env.AI) {
    try {
      const retry = await callWorkersAiOnce(env, prompt);
      if (retry.decision === 'found' && hasStructured(retry)) parsed = retry;
    } catch (err) {
      console.warn('Structured retry failed:', err instanceof Error ? err.message : err);
    }
  }
  if (!parsed) {
    console.error('Gemini lookup failed:', lastError);
    if (lastError instanceof GeminiError && lastError.status === 429) {
      throw new LookupServiceError(429, 'Hệ thống AI đang vượt giới hạn lượt gọi tạm thời. Vui lòng thử lại sau ít phút.');
    }
    if (lastError instanceof GeminiError && lastError.status === 504) {
      throw new LookupServiceError(504, 'Yêu cầu tra cứu mất quá nhiều thời gian phản hồi. Vui lòng thử lại với câu hỏi ngắn gọn hơn.');
    }
    throw new LookupServiceError(503, 'Không thể xử lý yêu cầu tra cứu lúc này. Vui lòng thử lại sau.');
  }

  if (parsed.decision === 'document_access_blocked') {
    return { status: 'policy_blocked', answer: POLICY_BLOCKED_MESSAGE };
  }
  if (parsed.decision === 'out_of_scope') {
    return { status: 'policy_blocked', answer: sanitizeOutputText(String(parsed.answer || '')) || OUT_OF_SCOPE_MESSAGE };
  }
  if (parsed.decision === 'personalized_clinical') {
    return { status: 'policy_blocked', answer: sanitizeOutputText(String(parsed.answer || '')) || DEFAULT_PERSONALIZED_REFUSAL_MESSAGE };
  }
  if (parsed.decision !== 'found' || passages.length === 0) {
    return { status: 'not_found', answer: NOT_FOUND_MESSAGE };
  }
  const cleanedAnswer = sanitizeOutputText(String(parsed.answer || ''));
  if (!cleanedAnswer || cleanedAnswer === NOT_FOUND_MESSAGE) {
    return { status: 'not_found', answer: NOT_FOUND_MESSAGE };
  }
  return { status: 'found', answer: cleanedAnswer, structured: sanitizeStructured(parsed.structured, passages) };
}

/** Khong co khoa Gemini: tra doan trich nguyen van kem nguon thay vi bao loi cung. */
function excerptFallback(
  passages: RetrievedPassage[]
): { status: LookupStatus; answer: string; structured?: StructuredLookupData } {
  if (passages.length === 0) return { status: 'not_found', answer: NOT_FOUND_MESSAGE };
  const parts = passages.slice(0, 3).map((p) => {
    const source = p.pageStart ? `${p.docTitle} (trang ${p.pageStart})` : p.docTitle;
    const excerpt = sanitizeOutputText(p.content).slice(0, 700);
    return `- **${source}:** ${excerpt}${p.content.length > 700 ? '…' : ''}`;
  });
  return {
    status: 'found',
    answer:
      'Hệ thống AI chưa được cấu hình khóa Gemini nên dưới đây là đoạn trích trực tiếp từ sách đã nạp:\n' +
      parts.join('\n') +
      '\n\n**Nguồn tham khảo:** ' +
      [...new Set(passages.slice(0, 3).map((p) => p.docTitle))].join('; '),
  };
}

async function buildSuggestions(
  env: Env,
  question: string,
  status: LookupStatus,
  structured: StructuredLookupData | undefined,
  lookupFocus?: LookupFocus
): Promise<{ suggestions?: DrugSuggestion[]; relatedSuggestions?: DrugSuggestion[] }> {
  if (lookupFocus === 'protocol') return {};
  if (status === 'not_found') {
    const suggestions = await findDidYouMeanDrugs(env.DB, question, 6);
    return suggestions.length > 0 ? { suggestions } : {};
  }
  if (status === 'found' && structured?.kind === 'drug' && structured.drugs?.length) {
    const foundNames = structured.drugs.flatMap((d) => {
      const base = d.name.replace(/\([^)]*\)/g, '').trim();
      return [d.name, base].filter(Boolean);
    });
    const related = (await findDidYouMeanDrugs(env.DB, question, 5, foundNames)).filter(
      (s) => s.similarity >= 0.62
    );
    return related.length > 0 ? { relatedSuggestions: related } : {};
  }
  return {};
}

async function commitLookup(
  env: Env,
  requestId: string,
  status: LookupStatus,
  answer: string,
  shouldIncrement: boolean,
  structuredJson: string | null
): Promise<{ status: LookupStatus; answer: string; structuredJson: string | null; totalLookups: number }> {
  const now = new Date().toISOString();
  try {
  // INSERT OR IGNORE truoc; chi tang bo dem khi dong nay thuc su duoc chen
  // (requestId trung do retry se khong dem lai).
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO lookup_requests (request_id, status, answer, structured_json, counted, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(requestId, status, answer, structuredJson, shouldIncrement ? 1 : 0, now)
    .run();
  if (shouldIncrement && inserted.meta.changes === 1) {
    await env.DB.prepare(
      'UPDATE lookup_stats SET total_lookups = total_lookups + 1, updated_at = ? WHERE id = 1'
    )
      .bind(now)
      .run();
  }
  const existing = await env.DB
    .prepare('SELECT status, answer, structured_json FROM lookup_requests WHERE request_id = ?')
    .bind(requestId)
    .first<{ status: LookupStatus; answer: string; structured_json: string | null }>();
  return {
    status: existing?.status ?? status,
    answer: existing?.answer ?? answer,
    structuredJson: existing?.structured_json ?? structuredJson,
    totalLookups: await getTotalLookups(env.DB),
  };
  } catch (err) {
    // Cham han muc ghi D1 trong ngay: van tra ket qua tra cuu, chi khong
    // luu lich su/dem luot. Tra cuu khong duoc chet vi viec ghi phu nay.
    console.warn('commitLookup skipped:', err instanceof Error ? err.message : err);
    let totalLookups = 0;
    try {
      totalLookups = await getTotalLookups(env.DB);
    } catch {
      totalLookups = 0;
    }
    return { status, answer, structuredJson, totalLookups };
  }
}

export async function processPublicLookup(
  env: Env,
  rawQuestion: string,
  requestId: string,
  options?: { speciesFilter?: SpeciesFilter; lookupFocus?: LookupFocus }
): Promise<PublicLookupResponse> {
  const question = rawQuestion.trim();

  const existing = await env.DB
    .prepare('SELECT status, answer, structured_json FROM lookup_requests WHERE request_id = ?')
    .bind(requestId)
    .first<{ status: LookupStatus; answer: string; structured_json: string | null }>();
  if (existing) {
    let structured: StructuredLookupData | undefined;
    if (existing.structured_json) {
      try {
        structured = JSON.parse(existing.structured_json) as StructuredLookupData;
      } catch {
        structured = undefined;
      }
    }
    const suggestionFields = await buildSuggestions(env, question, existing.status, structured, options?.lookupFocus);
    return {
      status: existing.status,
      answer: existing.answer,
      totalLookups: await getTotalLookups(env.DB),
      ...(structured ? { structured } : {}),
      ...suggestionFields,
    };
  }

  if (isDocumentAccessRequest(question)) {
    const committed = await commitLookup(env, requestId, 'policy_blocked', POLICY_BLOCKED_MESSAGE, false, null);
    return { status: committed.status, answer: committed.answer, totalLookups: committed.totalLookups };
  }

  const rawTokens = normalizeVietnamese(question)
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  const extraTerms =
    options?.lookupFocus === 'protocol' ? [] : await expandDrugAliasesForSearch(env.DB, rawTokens);

  // Chuyen khao thuoc can nhieu doan hon de du cac muc (co che, chi dinh,
  // lieu tung loai, chong chi dinh, tuong tac...) nhu ban mau.
  const passageLimit = options?.lookupFocus === 'drug' ? 8 : 6;
  const passages = await searchRelevantPassages(env.DB, question, passageLimit, { ...options, extraTerms });

  const synthesis = env.GEMINI_API_KEY
    ? await runGroundedSynthesis(env, question, passages, options)
    : excerptFallback(passages);

  // Thong ke quan tri (best-effort, khong lam hong tra cuu khi cham han muc ghi).
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS lookup_events (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         question TEXT NOT NULL,
         status TEXT NOT NULL,
         created_at TEXT NOT NULL
       )`
    ).run();
    await env.DB.prepare(
      'INSERT INTO lookup_events (question, status, created_at) VALUES (?, ?, ?)'
    )
      .bind(question.slice(0, 200), synthesis.status, new Date().toISOString())
      .run();
  } catch {
    // Bo qua.
  }

  const structuredJson = synthesis.structured ? JSON.stringify(synthesis.structured) : null;
  const committed = await commitLookup(
    env,
    requestId,
    synthesis.status,
    synthesis.answer,
    synthesis.status === 'found',
    structuredJson
  );
  const suggestionFields = await buildSuggestions(
    env, question, committed.status, synthesis.structured, options?.lookupFocus
  );
  return {
    status: committed.status,
    answer: committed.answer,
    totalLookups: committed.totalLookups,
    ...(synthesis.structured ? { structured: synthesis.structured } : {}),
    ...suggestionFields,
  };
}
