// Xac thuc Firebase ID token trong Worker (thay firebase-admin cua ban Node):
// lay khoa cong khai JWKS cua Google, kiem chu ky RS256 bang crypto.subtle,
// kiem iss/aud/exp/email_verified va danh sach ADMIN_EMAILS.
import type { Env } from './env';

export interface VerifiedAdminUser {
  uid: string;
  email: string;
  name: string;
}

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

interface Jwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

let jwksCache: { keys: Jwk[]; expiresAt: number } | null = null;

async function getJwks(): Promise<Jwk[]> {
  if (jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error('JWKS fetch failed');
  const data = (await res.json()) as { keys: Jwk[] };
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAge = /max-age=(\d+)/.exec(cacheControl);
  const ttlMs = maxAge ? Number(maxAge[1]) * 1000 : 60 * 60 * 1000;
  jwksCache = { keys: data.keys, expiresAt: Date.now() + Math.min(ttlMs, 6 * 60 * 60 * 1000) };
  return data.keys;
}

function base64UrlToBytes(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeJsonPart(part: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as Record<string, unknown>;
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId: string
): Promise<{ uid: string; email: string; emailVerified: boolean; name: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const header = decodeJsonPart(parts[0]);
  const payload = decodeJsonPart(parts[1]);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('Bad header');

  const keys = await getJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Unknown kid');

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!valid) throw new Error('Bad signature');

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('Bad iss');
  if (payload.aud !== projectId) throw new Error('Bad aud');
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) throw new Error('Expired');
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) throw new Error('Bad iat');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Bad sub');

  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  return {
    uid: payload.sub,
    email,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' && payload.name ? payload.name : email,
  };
}

export type AdminAuthResult =
  | { ok: true; admin: VerifiedAdminUser }
  | { ok: false; status: number; error: string };

export async function requireAdmin(req: Request, env: Env): Promise<AdminAuthResult> {
  const authHeader = req.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Vui lòng đăng nhập bằng tài khoản quản trị.' };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return { ok: false, status: 401, error: 'Phiên đăng nhập không hợp lệ.' };

  // Duong test local (chi khi DEV_ADMIN_TOKEN duoc dat trong .dev.vars).
  if (env.DEV_ADMIN_TOKEN && token === env.DEV_ADMIN_TOKEN) {
    return { ok: true, admin: { uid: 'dev-local', email: 'dev@localhost', name: 'Dev local' } };
  }

  try {
    const decoded = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
    const allowed = new Set(
      (env.ADMIN_EMAILS || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    );
    if (!decoded.email || !decoded.emailVerified || !allowed.has(decoded.email)) {
      return {
        ok: false,
        status: 403,
        error: 'Tài khoản của bạn không có quyền truy cập khu vực quản trị.',
      };
    }
    return { ok: true, admin: { uid: decoded.uid, email: decoded.email, name: decoded.name } };
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.',
    };
  }
}
