import fs from 'node:fs';
import path from 'node:path';
import { extractText } from 'unpdf';
import { cleanExtractedText, createDocument, getMeta, setMeta } from './db.ts';

const SEED_DIR = path.resolve(process.cwd(), 'server_data', 'seed_docs');

let indexingInProgress = false;
let seedPromise: Promise<void> | null = null;

export function isInitialIndexingInProgress(): boolean {
  return indexingInProgress;
}

export async function waitForInitialSeed(): Promise<void> {
  if (!seedPromise) {
    await startInitialSeedInBackground();
    return;
  }
  await seedPromise;
}

export async function extractTextFromBuffer(
  buffer: Buffer,
  fileType: 'pdf' | 'txt' | 'md'
): Promise<{ text: string; totalPages?: number }> {
  if (fileType === 'txt' || fileType === 'md') {
    return { text: cleanExtractedText(buffer.toString('utf8')) };
  }

  const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const result = await extractText(uint8, { mergePages: true });
  const rawText = Array.isArray(result.text) ? result.text.join('\n\n') : String(result.text ?? '');
  return {
    text: cleanExtractedText(rawText),
    totalPages: typeof result.totalPages === 'number' ? result.totalPages : undefined,
  };
}

export function startInitialSeedInBackground(): Promise<void> {
  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    await Promise.resolve();
    const alreadySeeded = getMeta('initial_seed_v1_completed');
    if (alreadySeeded === 'true') {
      return;
    }

    if (!fs.existsSync(SEED_DIR)) {
      setMeta('initial_seed_v1_completed', 'true');
      return;
    }

    const entries = fs
      .readdirSync(SEED_DIR)
      .filter((name) => name.toLowerCase().endsWith('.pdf'))
      .sort();

    if (entries.length === 0) {
      setMeta('initial_seed_v1_completed', 'true');
      return;
    }

    indexingInProgress = true;
    try {
      let index = 1;
      for (const fileName of entries) {
        const fullPath = path.resolve(SEED_DIR, fileName);
        if (!fullPath.startsWith(SEED_DIR + path.sep)) continue;

        try {
          const buffer = fs.readFileSync(fullPath);
          const { text } = await extractTextFromBuffer(buffer, 'pdf');
          if (text.length >= 20) {
            const neutralTitle = `Tài liệu nội bộ ${String(index).padStart(2, '0')}`;
            createDocument({
              title: neutralTitle,
              sourceType: 'pdf',
              content: text,
              seedKey: `seed_${index}_${buffer.length}`,
              isActive: true,
            });
            index += 1;
          }
        } catch (err) {
          console.error(`Failed to index seed document #${index}:`, err);
        }
      }
      setMeta('initial_seed_v1_completed', 'true');
    } finally {
      indexingInProgress = false;
    }
  })();

  return seedPromise;
}
