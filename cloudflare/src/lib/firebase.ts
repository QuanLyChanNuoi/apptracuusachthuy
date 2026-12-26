import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { DRIVE_SCOPE } from './drive';
import { doc, getDocFromServer, getFirestore, serverTimestamp, setDoc } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export async function signInWithGoogle(): Promise<void> {
  await signInWithPopup(auth, googleProvider);
}

export async function signOutAdmin(): Promise<void> {
  driveTokenCache = null;
  await signOut(auth);
}

// Access token Google Drive (scope drive.file): chi giu trong bo nho trinh
// duyet, khong luu xuong dia, khong gui len Worker. Het han sau khoang 1 gio
// thi xin lai (cua so cap quyen chi hien lan dau, cac lan sau thuong tu dong).
let driveTokenCache: { token: string; expiresAt: number } | null = null;

export async function getGoogleDriveAccessToken(): Promise<string> {
  if (driveTokenCache && driveTokenCache.expiresAt > Date.now()) {
    return driveTokenCache.token;
  }
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = auth.currentUser
      ? await reauthenticateWithPopup(auth.currentUser, provider)
      : await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    if (!accessToken) {
      throw new Error(
        'Chưa cấp quyền Google Drive cho app nên file gốc chưa được lưu lên Drive. ' +
          'Hãy thử lại và bấm Cho phép ở cửa sổ cấp quyền của Google.'
      );
    }
    // Token Google song khoang 1 gio; dung lai trong 50 phut cho chac.
    driveTokenCache = { token: accessToken, expiresAt: Date.now() + 50 * 60 * 1000 };
    return accessToken;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Chưa cấp quyền Google Drive')) {
      throw err;
    }
    const code = (err as { code?: string } | null)?.code ?? '';
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/user-cancelled'
    ) {
      throw new Error(
        'Quản trị đã đóng/từ chối cửa sổ cấp quyền Google Drive nên file gốc chưa được lưu lên Drive. ' +
          'Sách vẫn nạp vào kho tra cứu bình thường.'
      );
    }
    if (code === 'auth/user-mismatch' || code === 'auth/credential-already-in-use') {
      throw new Error(
        'Tài khoản Google vừa chọn không khớp tài khoản quản trị đang đăng nhập nên file gốc chưa được lưu lên Drive. ' +
          'Hãy chọn đúng tài khoản quản trị khi cấp quyền Drive.'
      );
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'Trình duyệt đã chặn cửa sổ cấp quyền Google Drive nên file gốc chưa được lưu lên Drive. ' +
          'Hãy cho phép cửa sổ bật lên (popup) cho trang này rồi tải sách lên lại.'
      );
    }
    throw new Error(
      'Không xin được quyền Google Drive nên file gốc chưa được lưu lên Drive. ' +
        'Sách vẫn nạp vào kho tra cứu bình thường.'
    );
  }
}

export type AdminActivityAction =
  | 'document_added'
  | 'document_updated'
  | 'document_deleted'
  | 'document_toggled'
  | 'reindexed';

export async function recordAdminActivity(
  action: AdminActivityAction,
  summary: string,
  documentCount: number
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  const activityId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `admin_activity/${activityId}`;

  try {
    await setDoc(doc(db, 'admin_activity', activityId), {
      actorUid: user.uid,
      action,
      summary: summary.slice(0, 240),
      documentCount: Math.max(0, Math.min(100000, Math.floor(documentCount))),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    // Log structured context without blocking the already-committed server update
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Handled gracefully
    }
  }
}
