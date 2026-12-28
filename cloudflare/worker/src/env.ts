export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // Workers AI (goi Free) lam du phong khi Gemini loi vi tri/qua tai.
  AI?: Ai;
  FIREBASE_PROJECT_ID: string;
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
  // Secrets (wrangler secret put) — khong bao gio ghi gia tri that vao code/Git.
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  ADMIN_EMAILS?: string;
  // Chi dat trong .dev.vars khi test local; tuyet doi khong dat tren production.
  DEV_ADMIN_TOKEN?: string;
  CORS_ALLOWED_ORIGINS?: string;
}
