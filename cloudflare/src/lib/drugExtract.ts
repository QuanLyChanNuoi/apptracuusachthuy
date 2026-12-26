// Trich xuat chi muc ten thuoc tu noi dung sach, chay trong trinh duyet quan tri
// luc nap tai lieu (ban Node quet o may chu; Workers Free chi co 10ms CPU/request
// nen viec quet toan bo kho phai lam truoc o phia trinh duyet).
// Logic port nguyen tu server/drugIndex.ts cua ban Node.
import { normalizeDrugString, toDrugSkeleton } from './textUtils';

export interface DrugIndexEntry {
  name: string;
  displayName: string;
  aliases: string[];
  redirectTo?: string;
  normName: string;
  skeletonName: string;
  normAliases: Array<{ raw: string; norm: string; skeleton: string }>;
}

const NON_DRUG_HEADINGS = new Set([
  'cho',
  'meo',
  'lieu',
  'luong',
  'thuoc',
  'duong',
  'tiem',
  'uong',
  'truyen',
  'dich',
  'ngay',
  'gio',
  'tuan',
  'thang',
  'hoac',
  'neu',
  'khi',
  'trong',
  'theo',
  'sach',
  'bang',
  'muc',
  'phan',
  'chuong',
  'bai',
  'buoc',
  'benh',
  'trieu',
  'chung',
  'nguyen',
  'nhan',
  'chan',
  'doan',
  'dieu',
  'tri',
  'phac',
  'quy',
  'trinh',
  'cham',
  'soc',
  'theo',
  'doi',
  'luu',
  'y',
  'chu',
  'ghi',
  'canh',
  'bao',
  'chong',
  'chi',
  'dinh',
  'tac',
  'dung',
  'phu',
  'tuong',
  'giam',
  'dau',
  'khang',
  'sinh',
  'viem',
  'non',
  'sot',
  'soc',
  'mat',
  'nuoc',
  'combo',
  'bo',
  'sung',
  'kiem',
  'tra',
  'xet',
  'nghiem',
  'ket',
  'qua',
  'bsava',
  'small',
  'animal',
  'formulary',
  'formulations',
  'action',
  'use',
  'doses',
  'dogs',
  'cats',
  'all',
  'note',
  'notes',
  'warning',
  'warnings',
  'appendix',
  'table',
  'index',
  'other',
  'general',
  'see',
  'none',
  'acetate',
  'chloride',
  'sodium',
  'potassium',
  'calcium',
  'sulfate',
  'sulphate',
  'hydrochloride',
  'phosphate',
  'succinate',
  'maleate',
  'tartrate',
  'citrate',
  'nitrate',
  'bromide',
  'gluconate',
  'solution',
  'suspension',
  'injection',
  'tablets',
  'capsules',
]);

// Known clinical shorthand & spelling variants found in imported veterinary books
const BUILTIN_DRUG_ALIASES: Record<string, string[]> = {
  metronidazole: ['Metronidzole', 'Flagyl', 'Metrolyl'],
  dexamethasone: ['Dexa', 'Dexamethason'],
  'vitamin k1': ['Vit K', 'Vitamin K', 'Phytomenadione'],
  paracetamol: ['Acetaminophen'],
  amoxicillin: ['Amoxycillin'],
  'co-amoxiclav': ['Amoxicillin/Clavulanate', 'Amoxicillin clavulanic acid', 'Augmentin', 'Synulox'],
  acepromazine: ['ACP'],
  adrenaline: ['Epinephrine'],
  aciclovir: ['Acyclovir', 'Zovirax'],
  cefalexin: ['Cephalexin', 'Cefalexine'],
  alfaxalone: ['Alphaxalone', 'Alfaxan'],
  tetracaine: ['Amethocaine'],
};

const CANONICAL_TYPO_REMAP: Record<string, string> = {
  metronidzole: 'Metronidazole',
};

function capitalizeLeading(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}





function cleanBrandToken(raw: string): string {
  return raw
    .replace(/\b(POM-V|POM-VPS|POM|GSL|NFA-VPS|AVM-GSL|CD\s*SCHEDULE\s*\d+|SCHEDULE\s*\d+)\b/gi, '')
    .replace(/[*()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDrugName(raw: string): string {
  return raw
    .replace(/\*+$/g, '')
    .replace(/\s+[A-Z]$/, '') // Strip stray BSAVA single-letter section marker
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyDrugHeader(name: string): boolean {
  if (!name || name.length < 3 || name.length > 64) return false;
  if (/^\d/.test(name)) return false;
  if (/[.!?]$/.test(name)) return false;
  if (/\b(see|bsava|edition|formulary|small animal|last updated|other products|for modified|appendix|chapter|section|table|page)\b/i.test(name)) {
    return false;
  }
  const norm = normalizeDrugString(name);
  if (!norm || norm.length < 3) return false;
  const words = norm.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 6) return false;
  if (words.every((w) => NON_DRUG_HEADINGS.has(w))) return false;
  if (NON_DRUG_HEADINGS.has(words[0])) return false;
  // Require mostly ASCII/Latin pharmacological characters
  if (!/^[a-zA-Z0-9\s/(),+'-]+$/.test(name.replace(/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/gi, 'a'))) {
    return false;
  }
  return true;
}

let cachedVersionKey = '';
let cachedEntries: DrugIndexEntry[] = [];

export function extractDrugEntries(chunkContents: string[]): DrugIndexEntry[] {
  const rows = chunkContents.map((content) => ({ content }));
  if (rows.length === 0) return [];

  const map = new Map<
    string,
    {
      name: string;
      displayName: string;
      aliases: Set<string>;
      redirectTo?: string;
    }
  >();

  const upsert = (
    rawName: string,
    aliases: string[] = [],
    redirectTo?: string,
    explicitDisplay?: string
  ) => {
    let clean = cleanDrugName(rawName);
    if (!isLikelyDrugHeader(clean)) return;
    const remapped = CANONICAL_TYPO_REMAP[normalizeDrugString(clean)];
    if (remapped) {
      aliases = [clean, ...aliases];
      clean = remapped;
    }
    clean = capitalizeLeading(clean);
    const key = normalizeDrugString(clean);
    if (!key) return;

    const existing = map.get(key) ?? {
      name: clean,
      displayName: explicitDisplay ? capitalizeLeading(cleanDrugName(explicitDisplay)) : clean,
      aliases: new Set<string>(),
      redirectTo: redirectTo ? capitalizeLeading(cleanDrugName(redirectTo)) : undefined,
    };

    // Prefer capitalized / richer display name
    if (/^[A-Z]/.test(clean) && !/^[A-Z]/.test(existing.name)) {
      existing.name = clean;
    }
    if (explicitDisplay) {
      const nextDisp = capitalizeLeading(cleanDrugName(explicitDisplay));
      if (existing.displayName.toLowerCase() === existing.name.toLowerCase() || nextDisp.length > existing.displayName.length) {
        existing.displayName = nextDisp;
      }
    }

    for (const alias of aliases) {
      const cleanedAlias = cleanBrandToken(alias);
      if (
        cleanedAlias &&
        cleanedAlias.length >= 2 &&
        cleanedAlias.length <= 45 &&
        normalizeDrugString(cleanedAlias) !== key &&
        !/^(and|or|generic|various|proprietary|injection|oral|tablets?|solution|p)$/i.test(cleanedAlias)
      ) {
        existing.aliases.add(cleanedAlias);
      }
    }

    if (redirectTo && !existing.redirectTo) {
      const cleanedRedirect = capitalizeLeading(cleanDrugName(redirectTo));
      if (isLikelyDrugHeader(cleanedRedirect)) {
        existing.redirectTo = cleanedRedirect;
      }
    }

    map.set(key, existing);
  };

  for (const row of rows) {
    const lines = row.content
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Pattern 1: BSAVA cross-reference "Acetaminophen see Paracetamol"
      const seeMatch = line.match(
        /^([A-Z][A-Za-z0-9\s/(),+'-]{2,45}?)\s+see\s+([A-Za-z0-9\s/(),+'-]{2,45})$/
      );
      if (
        seeMatch &&
        !/appendix|table|section|part|page|chapter|sedation|analgesia|protocol/i.test(seeMatch[2])
      ) {
        const fromName = cleanDrugName(seeMatch[1]);
        const toName = cleanDrugName(seeMatch[2].replace(/\([^)]*$/, ''));
        if (
          isLikelyDrugHeader(fromName) &&
          isLikelyDrugHeader(toName) &&
          !/\bof$/i.test(toName)
        ) {
          upsert(toName, [fromName]);
          upsert(fromName, [], toName);
        }
        continue;
      }

      // Pattern 2: BSAVA monograph "Formulations:" header
      if (/^Formulations:/i.test(line)) {
        let k = i - 1;
        const brandTokens: string[] = [];
        let inParenBlock = false;

        while (k >= Math.max(0, i - 6)) {
          const prev = lines[k];
          if (/\bsee\b/i.test(prev)) {
            k--;
            continue;
          }
          if (
            /\b(POM-V|POM-VPS|POM|GSL|NFA-VPS|AVM-GSL)\b/.test(prev) ||
            prev.endsWith(')') ||
            inParenBlock
          ) {
            const stripped = prev
              .replace(/\b(POM-V|POM-VPS|POM|GSL|NFA-VPS|AVM-GSL|P)\b/g, '')
              .replace(/[()]/g, ' ');
            for (const part of stripped.split(/[,;]/)) {
              const cleaned = cleanBrandToken(part);
              if (cleaned.length >= 3 && cleaned.length <= 35) {
                brandTokens.push(cleaned);
              }
            }
            if (prev.includes('(') && !prev.includes(')')) {
              inParenBlock = false;
            } else if (prev.includes(')') && !prev.includes('(')) {
              inParenBlock = true;
            } else if (prev.startsWith('(') && prev.includes(')')) {
              inParenBlock = false;
            }
            k--;
            continue;
          }

          if (isLikelyDrugHeader(prev)) {
            const altMatch = prev.match(/^([^(]+)\(([^)]+)\)\*?$/);
            if (altMatch) {
              const main = cleanDrugName(altMatch[1]);
              const alt = cleanDrugName(altMatch[2]);
              upsert(main, [alt, ...brandTokens], undefined, `${main} (${alt})`);
            } else {
              upsert(prev, brandTokens);
            }
          }
          break;
        }
        continue;
      }

      // Pattern 3: Vietnamese emergency/clinical concise drug lines "DrugName: 0.1-0.5 mg/kg ..."
      if (/\b(?:mg|mcg|ug|ml|iu)\/kg\b/i.test(line)) {
        const doseLineMatch = line.match(
          /^([A-Z][A-Za-z0-9-]{3,28})(?:\s*\([^)]{2,25}\))?\s*(?::|-|\s+(?:chó|mèo|dog|cat|\d))\s*.*\b(?:mg|mcg|ug|ml|iu)\/kg\b/i
        );
        if (doseLineMatch) {
          const candidate = cleanDrugName(doseLineMatch[1]);
          if (isLikelyDrugHeader(candidate) && candidate.length >= 4) {
            upsert(candidate);
          }
        }
      }
    }
  }

  // Enrich entries present in corpus with known spelling/shorthand aliases
  for (const [canonicalNorm, extraAliases] of Object.entries(BUILTIN_DRUG_ALIASES)) {
    const existing = map.get(canonicalNorm);
    if (existing) {
      for (const a of extraAliases) {
        existing.aliases.add(a);
      }
    }
  }

  // Resolve redirect targets into canonical entries where possible
  const entries: DrugIndexEntry[] = [];
  for (const item of map.values()) {
    const aliasesArr = Array.from(item.aliases);
    entries.push({
      name: item.name,
      displayName: item.displayName,
      aliases: aliasesArr,
      redirectTo: item.redirectTo,
      normName: normalizeDrugString(item.name),
      skeletonName: toDrugSkeleton(normalizeDrugString(item.name)),
      normAliases: aliasesArr.map((a) => {
        const n = normalizeDrugString(a);
        return { raw: a, norm: n, skeleton: toDrugSkeleton(n) };
      }),
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return entries;
}

