function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed;
}

const apkOrigin = typeof window === 'undefined' ? undefined :
  (window as Window & { __TRA_CUU_API_ORIGIN__?: string }).__TRA_CUU_API_ORIGIN__;

export const API_BASE_URL = normalizeBaseUrl(apkOrigin ?? import.meta.env.VITE_API_BASE_URL);

export function isNativeCapacitor(): boolean {
  // Ban Cloudflare chi phuc vu web (cung domain /api). Van giu co apkOrigin
  // de ban dong goi APK (neu co) tro API ve dia chi Worker.
  return apkOrigin !== undefined;
}

export function isMissingNativeApiBaseUrl(): boolean {
  return isNativeCapacitor() && !API_BASE_URL;
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!API_BASE_URL) {
    return normalizedPath;
  }
  return `${API_BASE_URL}${normalizedPath}`;
}
