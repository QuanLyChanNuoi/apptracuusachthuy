import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, serverTimestamp, setDoc } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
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
  await signOut(auth);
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
