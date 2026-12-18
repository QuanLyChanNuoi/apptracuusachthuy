import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import fs from 'node:fs';
import path from 'node:path';

export interface VerifiedAdminUser {
  uid: string;
  email: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      adminUser?: VerifiedAdminUser;
    }
  }
}

function loadFirebaseProjectId(): string {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('Missing firebase-applet-config.json');
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
  if (!raw.projectId || raw.projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId is not configured');
  }
  return raw.projectId;
}

const projectId = loadFirebaseProjectId();
const adminApp = getApps().length ? getApp() : initializeApp({ projectId });
const adminAuth = getAuth(adminApp);

function getAllowedAdminEmails(): Set<string> {
  const emails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map(email => email.trim().toLowerCase())
    .filter(Boolean);
  return new Set(emails);
}

export async function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Vui lòng đăng nhập bằng tài khoản quản trị.' });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  try {
    // Cryptographic signature & claims verification (requires no IAM role)
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').toLowerCase();
    const emailVerified = decoded.email_verified === true;
    const allowedAdmins = getAllowedAdminEmails();

    if (!email || !emailVerified || !allowedAdmins.has(email)) {
      res.status(403).json({
        error: 'Tài khoản của bạn không có quyền truy cập khu vực quản trị.',
      });
      return;
    }

    req.adminUser = {
      uid: decoded.uid,
      email,
      name: typeof decoded.name === 'string' && decoded.name ? decoded.name : email,
    };
    next();
  } catch {
    res.status(401).json({
      error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.',
    });
  }
}
