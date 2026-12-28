// Kiem tra nguon tai lieu mo theo lich, dua vao hang cho duyet trong quan tri.
// Khong tu nap vao kho sach: admin duyet moi xu ly tiep.
import type { Env } from './env';

const FEEDS = [
  { source: 'Frontiers in Veterinary Science', url: 'https://www.frontiersin.org/journals/veterinary-science/rss' },
  { source: 'BMC Veterinary Research', url: 'https://bmcvetres.biomedcentral.com/articles/most-recent/rss.xml' },
];

// Chu de/loai vat nuoi admin chon de loc tai lieu moi (dieu tri benh theo loai).
export const SOURCE_TOPICS: Record<string, string[]> = {
  cho: ['dog', 'canine'],
  meo: ['cat', 'feline'],
  chim: ['bird', 'avian', 'poultry', 'chicken', 'duck'],
  heo: ['pig', 'swine', 'porcine'],
  gia_cam: ['poultry', 'chicken', 'duck', 'broiler', 'layer'],
  trau_bo: ['cattle', 'bovine', 'buffalo', 'cow', 'dairy'],
  ngua: ['horse', 'equine'],
  thuy_san: ['fish', 'aquatic', 'shrimp', 'aquaculture'],
  thuoc: ['drug', 'pharmac', 'antibiotic', 'antimicrobial', 'vaccine'],
};

export async function ensureSourceTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS source_schedule (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 1,
      day_of_week INTEGER NOT NULL DEFAULT 1,
      hour INTEGER NOT NULL DEFAULT 8,
      minute INTEGER NOT NULL DEFAULT 30,
      last_run_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS source_proposals (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      published_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    )`),
    db.prepare('INSERT OR IGNORE INTO source_schedule (id) VALUES (1)'),
  ]);
  // Cot chu de them sau: bo qua neu da ton tai.
  try {
    await db.prepare("ALTER TABLE source_schedule ADD COLUMN topics TEXT NOT NULL DEFAULT ''").run();
  } catch {
    // Da co cot topics.
  }
  try {
    await db.prepare('ALTER TABLE source_proposals ADD COLUMN title_vi TEXT').run();
  } catch {
    // Da co cot title_vi.
  }
}

// Dich tieu de tai lieu sang tieng Viet de admin tien tra cuu.
// Uu tien Groq (Workers AI co the het han muc ngay), du phong Workers AI.
async function translateTitleVi(env: Env, title: string): Promise<string | null> {
  if (env.GROQ_API_KEY) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'llama-3.1-8b-instant',
          messages: [
            {
              role: 'system',
              content:
                'Dich tieu de tai lieu thu y sau sang tieng Viet ngan gon, giu nguyen ten thuoc/hoat chat va ten rieng. Chi tra ve ban dich, khong giai thich.',
            },
            { role: 'user', content: title },
          ],
          max_tokens: 200,
          temperature: 0.2,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) return text.slice(0, 500);
      }
    } catch {
      // Thu Workers AI ben duoi.
    }
  }
  if (!env.AI) return null;
  try {
    const res = (await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [
        {
          role: 'system',
          content:
            'Dich tieu de tai lieu thu y sau sang tieng Viet ngan gon, giu nguyen ten thuoc/hoat chat va ten rieng. Chi tra ve ban dich, khong giai thich.',
        },
        { role: 'user', content: title },
      ],
      max_tokens: 200,
    })) as { response?: string };
    const text = res.response?.trim();
    return text ? text.slice(0, 500) : null;
  } catch {
    return null;
  }
}

export interface SourceSchedule {
  enabled: boolean;
  dayOfWeek: number; // 0=CN ... 6=T7 (gio Viet Nam)
  hour: number;
  minute: number;
  topics: string[];
  lastRunAt: string | null;
}

export async function getSourceSchedule(db: D1Database): Promise<SourceSchedule> {
  await ensureSourceTables(db);
  const row = await db
    .prepare('SELECT enabled, day_of_week, hour, minute, topics, last_run_at FROM source_schedule WHERE id = 1')
    .first<{ enabled: number; day_of_week: number; hour: number; minute: number; topics: string; last_run_at: string | null }>();
  return {
    enabled: row?.enabled !== 0,
    dayOfWeek: row?.day_of_week ?? 1,
    hour: row?.hour ?? 8,
    minute: row?.minute ?? 30,
    topics: (row?.topics ?? '').split(',').filter((t) => t in SOURCE_TOPICS),
    lastRunAt: row?.last_run_at ?? null,
  };
}

export async function updateSourceSchedule(
  db: D1Database,
  input: { enabled?: unknown; dayOfWeek?: unknown; hour?: unknown; minute?: unknown; topics?: unknown }
): Promise<SourceSchedule> {
  const cur = await getSourceSchedule(db);
  const clamp = (v: unknown, min: number, max: number, fallback: number) => {
    const n = typeof v === 'number' ? Math.floor(v) : NaN;
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  const next: SourceSchedule = {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : cur.enabled,
    dayOfWeek: clamp(input.dayOfWeek, 0, 6, cur.dayOfWeek),
    hour: clamp(input.hour, 0, 23, cur.hour),
    minute: clamp(input.minute, 0, 59, cur.minute),
    topics: Array.isArray(input.topics)
      ? input.topics.filter((t): t is string => typeof t === 'string' && t in SOURCE_TOPICS)
      : cur.topics,
    lastRunAt: cur.lastRunAt,
  };
  await db
    .prepare('UPDATE source_schedule SET enabled = ?, day_of_week = ?, hour = ?, minute = ?, topics = ? WHERE id = 1')
    .bind(next.enabled ? 1 : 0, next.dayOfWeek, next.hour, next.minute, next.topics.join(','))
    .run();
  return next;
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .trim();
}

export async function checkOpenSources(env: Env): Promise<{ added: number; checked: string[] }> {
  await ensureSourceTables(env.DB);
  const cfg = await getSourceSchedule(env.DB);
  const keywords = cfg.topics.flatMap((t) => SOURCE_TOPICS[t] ?? []);
  let added = 0;
  const checked: string[] = [];
  for (const feed of FEEDS) {
    try {
      const res = await fetch(feed.url, { headers: { 'User-Agent': 'TraCuuSachThuY/1.0' } });
      if (!res.ok) continue;
      checked.push(feed.source);
      const xml = await res.text();
      const items = xml.split(/<item[\s>]/).slice(1, 16);
      for (const item of items) {
        const title = decodeXml(/<title>([\s\S]*?)<\/title>/.exec(item)?.[1] ?? '');
        const link = decodeXml(/<link>([\s\S]*?)<\/link>/.exec(item)?.[1] ?? '');
        const pub = decodeXml(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(item)?.[1] ?? '');
        if (!title || !link.startsWith('http')) continue;
        // Co chon chu de thi chi lay tai lieu dieu tri benh dung loai da chon.
        if (keywords.length > 0) {
          const hay = title.toLowerCase();
          if (!keywords.some((k) => hay.includes(k))) continue;
        }
        const exists = await env.DB
          .prepare('SELECT id FROM source_proposals WHERE url = ?')
          .bind(link.slice(0, 1000))
          .first();
        if (exists) continue;
        const titleVi = await translateTitleVi(env, title);
        const r = await env.DB
          .prepare(
            `INSERT OR IGNORE INTO source_proposals (id, title, title_vi, source, url, published_at, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
          )
          .bind(crypto.randomUUID(), title.slice(0, 500), titleVi, feed.source, link.slice(0, 1000), pub || null, new Date().toISOString())
          .run();
        if (r.meta.changes > 0) added++;
      }
    } catch {
      // Bo qua nguon loi, thu nguon tiep theo.
    }
  }
  await env.DB
    .prepare('UPDATE source_schedule SET last_run_at = ? WHERE id = 1')
    .bind(new Date().toISOString())
    .run();
  return { added, checked };
}

/** Dich bo sung cac de xuat cu chua co ban dich tieng Viet (toi da 15/lan). */
export async function backfillProposalTranslations(env: Env): Promise<number> {
  await ensureSourceTables(env.DB);
  const { results } = await env.DB
    .prepare(
      `SELECT id, title FROM source_proposals
       WHERE title_vi IS NULL OR title_vi = '' ORDER BY created_at DESC LIMIT 15`
    )
    .all<{ id: string; title: string }>();
  let done = 0;
  for (const row of results ?? []) {
    const vi = await translateTitleVi(env, row.title);
    if (!vi) continue;
    try {
      await env.DB
        .prepare('UPDATE source_proposals SET title_vi = ? WHERE id = ?')
        .bind(vi, row.id)
        .run();
      done++;
    } catch {
      // Cham han muc ghi D1: dung, lan sau dich tiep.
      break;
    }
  }
  return done;
}

export async function listSourceProposals(db: D1Database) {
  await ensureSourceTables(db);
  const { results } = await db
    .prepare(
      `SELECT id, title, title_vi, source, url, published_at, status, created_at
       FROM source_proposals ORDER BY created_at DESC LIMIT 100`
    )
    .all();
  return results;
}

export async function setProposalStatus(db: D1Database, id: string, status: string): Promise<boolean> {
  if (!['pending', 'approved', 'rejected'].includes(status)) return false;
  await ensureSourceTables(db);
  const r = await db.prepare('UPDATE source_proposals SET status = ? WHERE id = ?').bind(status, id).run();
  return r.meta.changes > 0;
}

// Cron cua Cloudflare chay moi gio; ham nay chi kiem tra khi dung thu/gio admin da chon (gio VN).
export async function runScheduledSourceCheck(env: Env): Promise<void> {
  const cfg = await getSourceSchedule(env.DB);
  if (!cfg.enabled) return;
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  if (vn.getUTCDay() !== cfg.dayOfWeek) return;
  if (vn.getUTCHours() !== cfg.hour) return;
  const today = vn.toISOString().slice(0, 10);
  if (cfg.lastRunAt && cfg.lastRunAt.slice(0, 10) === today) return;
  await checkOpenSources(env);
}
