// Lich su tra cuu + thuoc yeu thich luu tren may nguoi dung (localStorage).
const HISTORY_KEY = 'tcs-lookup-history';
const FAVORITES_KEY = 'tcs-favorite-drugs';
const MAX_HISTORY = 12;

function readList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Bo qua khi trinh duyet chan luu tru.
  }
}

export function getLookupHistory(): string[] {
  return readList(HISTORY_KEY);
}

export function recordLookupHistory(name: string): string[] {
  const clean = name.trim();
  if (!clean) return getLookupHistory();
  const next = [clean, ...getLookupHistory().filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(
    0,
    MAX_HISTORY
  );
  writeList(HISTORY_KEY, next);
  return next;
}

export function clearLookupHistory(): string[] {
  writeList(HISTORY_KEY, []);
  return [];
}

export function getFavoriteDrugs(): string[] {
  return readList(FAVORITES_KEY);
}

export function toggleFavoriteDrug(name: string): string[] {
  const clean = name.trim();
  const current = getFavoriteDrugs();
  const exists = current.some((x) => x.toLowerCase() === clean.toLowerCase());
  const next = exists
    ? current.filter((x) => x.toLowerCase() !== clean.toLowerCase())
    : [clean, ...current];
  writeList(FAVORITES_KEY, next);
  return next;
}
