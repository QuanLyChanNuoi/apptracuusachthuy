// Luu tep goc (PDF/TXT/MD) len Google Drive cua chinh quan tri, ngay tu
// trinh duyet. Khong dung service account, khong secret: access token OAuth
// (scope drive.file) lay qua Firebase Auth (xem getGoogleDriveAccessToken
// trong firebase.ts), chi nam trong bo nho trinh duyet, khong gui len Worker.
// Scope drive.file: app chi thay duoc tep/thu muc do chinh app tao ra.
export const DRIVE_FOLDER_NAME = 'TraCuuSachThuY';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // boi so cua 256 KB theo yeu cau Drive

export interface DriveUploadResult {
  id: string;
  webViewLink: string;
}

interface DriveErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

/** Dich loi Drive API thanh thong diep tieng Viet ro rang cho quan tri. */
export function describeDriveError(status: number, body: DriveErrorBody | null): string {
  const reason = body?.error?.errors?.[0]?.reason ?? '';
  const detail = body?.error?.message ?? '';
  const haystack = `${reason} ${body?.error?.status ?? ''} ${detail}`.toLowerCase();

  if (
    haystack.includes('service_disabled') ||
    haystack.includes('accessnotconfigured') ||
    haystack.includes('has not been used') ||
    haystack.includes('is disabled')
  ) {
    return (
      'Google Drive API chưa được bật cho dự án Google Cloud của app nên chưa lưu được file gốc lên Drive. ' +
      'Vào console.cloud.google.com/apis/library/drive.googleapis.com (dự án cryptic-utility-nlhpf), bấm Enable rồi tải sách lên lại.'
    );
  }
  if (
    haystack.includes('storagequotaexceeded') ||
    haystack.includes('quota') ||
    haystack.includes('insufficient storage')
  ) {
    return 'Google Drive của tài khoản quản trị đã đầy dung lượng nên chưa lưu được file gốc. Hãy giải phóng dung lượng Drive rồi tải sách lên lại.';
  }
  if (status === 401 || haystack.includes('autherror') || haystack.includes('invalid credentials')) {
    return 'Phiên cấp quyền Google Drive đã hết hạn hoặc bị thu hồi. Hãy tải sách lên lại và cấp quyền Drive khi được hỏi.';
  }
  if (status === 403) {
    return 'Google Drive từ chối quyền lưu file (có thể quản trị chưa cấp đủ quyền Drive cho app). Hãy thử lại và bấm Cho phép ở cửa sổ cấp quyền.';
  }
  return `Không lưu được file gốc lên Google Drive (Google báo lỗi ${status}${detail ? `: ${detail}` : ''}).`;
}

async function driveJson<T>(
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new Error('Không kết nối được tới Google Drive. Vui lòng kiểm tra mạng và thử lại.');
  }
  const data = (await res.json().catch(() => null)) as (T & DriveErrorBody) | null;
  if (!res.ok) throw new Error(describeDriveError(res.status, data));
  return data as T;
}

/** Cau truy van tim thu muc do app tao (scope drive.file chi thay tep cua app). */
export function buildFolderQuery(folderName: string = DRIVE_FOLDER_NAME): string {
  const escaped = folderName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
}

/** Metadata gui kem khi tao phien tai len (resumable upload). */
export function buildUploadMetadata(
  file: { name: string; type?: string },
  folderId: string
): { name: string; mimeType: string; parents: string[] } {
  return {
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    parents: [folderId],
  };
}

/** Tim thu muc TraCuuSachThuY trong Drive quan tri, chua co thi tao moi. */
export async function findOrCreateDriveFolder(accessToken: string): Promise<string> {
  const params = new URLSearchParams({
    q: buildFolderQuery(),
    fields: 'files(id,name)',
    spaces: 'drive',
    pageSize: '1',
  });
  const found = await driveJson<{ files?: Array<{ id: string }> }>(
    accessToken,
    `${DRIVE_API}/files?${params.toString()}`
  );
  const existingId = found.files?.[0]?.id;
  if (existingId) return existingId;

  const created = await driveJson<{ id: string }>(accessToken, `${DRIVE_API}/files`, {
    method: 'POST',
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!created.id) throw new Error('Không tạo được thư mục TraCuuSachThuY trên Google Drive.');
  return created.id;
}

function uploadChunk(
  sessionUrl: string,
  chunk: Blob,
  start: number,
  total: number,
  onChunkProgress?: (loadedInChunk: number) => void
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', sessionUrl);
    xhr.setRequestHeader(
      'Content-Range',
      `bytes ${start}-${start + chunk.size - 1}/${total}`
    );
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onChunkProgress?.(e.loaded);
    };
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
    xhr.onerror = () =>
      reject(new Error('Mất kết nối khi đang tải file gốc lên Google Drive.'));
    xhr.send(chunk);
  });
}

/**
 * Tai tep goc len thu muc TraCuuSachThuY trong Drive quan tri
 * (resumable upload theo tung khuc 8 MB, co bao tien do 0..100).
 */
export async function uploadFileToDrive(
  file: File,
  accessToken: string,
  onProgress?: (percent: number) => void
): Promise<DriveUploadResult> {
  const folderId = await findOrCreateDriveFolder(accessToken);
  const metadata = buildUploadMetadata(file, folderId);

  let sessionRes: Response;
  try {
    sessionRes = await fetch(
      `${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id,webViewLink`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Upload-Content-Type': metadata.mimeType,
          'X-Upload-Content-Length': String(file.size),
        },
        body: JSON.stringify(metadata),
      }
    );
  } catch {
    throw new Error('Không kết nối được tới Google Drive. Vui lòng kiểm tra mạng và thử lại.');
  }
  if (!sessionRes.ok) {
    const data = (await sessionRes.json().catch(() => null)) as DriveErrorBody | null;
    throw new Error(describeDriveError(sessionRes.status, data));
  }
  const sessionUrl = sessionRes.headers.get('Location');
  if (!sessionUrl) {
    throw new Error('Google Drive không cấp phiên tải lên. Vui lòng thử lại.');
  }

  const total = file.size;
  let start = 0;
  let finalBody = '';
  // Tep rong khong xay ra (da kiem tra noi dung truoc), nhung van xu ly an toan.
  if (total === 0) {
    const res = await uploadChunk(sessionUrl, file.slice(0, 0), 0, 0);
    finalBody = res.body;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(describeDriveError(res.status, safeParse(finalBody)));
    }
  }
  while (start < total) {
    const chunk = file.slice(start, Math.min(total, start + UPLOAD_CHUNK_BYTES));
    const res = await uploadChunk(sessionUrl, chunk, start, total, (loaded) => {
      onProgress?.(Math.min(100, Math.round(((start + loaded) / total) * 100)));
    });
    if (res.status === 308) {
      // Drive da nhan khuc nay, gui khuc tiep theo.
      start += chunk.size;
      onProgress?.(Math.min(100, Math.round((start / total) * 100)));
      continue;
    }
    if (res.status >= 200 && res.status < 300) {
      finalBody = res.body;
      start = total;
      break;
    }
    throw new Error(describeDriveError(res.status, safeParse(res.body)));
  }
  onProgress?.(100);

  const parsed = safeParse(finalBody) as { id?: string; webViewLink?: string } | null;
  if (!parsed?.id) {
    throw new Error('Google Drive đã nhận file nhưng không trả về mã file. Vui lòng kiểm tra lại trong Drive.');
  }
  return {
    id: parsed.id,
    webViewLink: parsed.webViewLink || `https://drive.google.com/file/d/${parsed.id}/view`,
  };
}

function safeParse(text: string): DriveErrorBody | null {
  try {
    return JSON.parse(text) as DriveErrorBody;
  } catch {
    return null;
  }
}
