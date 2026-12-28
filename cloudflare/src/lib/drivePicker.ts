// Chon sach tu Google Drive cua quan tri bang Google Picker.
// Scope drive.file: app chi truy cap tep quan tri tu chon trong Picker,
// khong xem toan bo Drive. Tep chon xong tai ve trinh duyet roi nap nhu
// tep tu may (tu tach phan neu sach lon).
import firebaseConfig from '../../firebase-applet-config.json';
import { getGoogleDriveAccessToken } from './firebase';

declare global {
  interface Window {
    gapi?: {
      load: (api: string, cb: () => void) => void;
    };
    google?: {
      picker: {
        Action: { PICKED: string; CANCEL: string };
        DocsView: new () => {
          setMimeTypes: (types: string) => unknown;
          setIncludeFolders: (v: boolean) => unknown;
        };
        PickerBuilder: new () => {
          addView: (view: unknown) => unknown;
          setOAuthToken: (token: string) => unknown;
          setDeveloperKey: (key: string) => unknown;
          setAppId: (id: string) => unknown;
          setCallback: (cb: (data: PickerData) => void) => unknown;
          build: () => { setVisible: (v: boolean) => void };
        };
      };
    };
  }
}

interface PickerData {
  action: string;
  docs?: Array<{ id: string; name: string; mimeType: string; sizeBytes?: number }>;
}

function loadPickerScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.google?.picker) return resolve();
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.onload = () => {
      if (!window.gapi) return reject(new Error('Không tải được Google Picker.'));
      window.gapi.load('picker', () => resolve());
    };
    script.onerror = () => reject(new Error('Không tải được Google Picker, kiểm tra mạng rồi thử lại.'));
    document.head.appendChild(script);
  });
}

export interface PickedDriveBook {
  file: File;
  driveFileId: string;
  driveUrl: string;
}

/** Mo Picker, tra ve sach quan tri da chon kem ma file Drive goc (null neu huy). */
export async function pickBookFromDrive(): Promise<PickedDriveBook | null> {
  const token = await getGoogleDriveAccessToken();
  await loadPickerScript();
  const picker = window.google?.picker;
  if (!picker) throw new Error('Không mở được cửa sổ chọn sách từ Google Drive.');

  const picked = await new Promise<PickerData['docs']>((resolve) => {
    const view = new picker.DocsView();
    view.setMimeTypes('application/pdf,text/plain,text/markdown');
    view.setIncludeFolders(true);
    const builder = new picker.PickerBuilder();
    builder.addView(view);
    builder.setOAuthToken(token);
    builder.setDeveloperKey(firebaseConfig.apiKey);
    builder.setAppId(firebaseConfig.messagingSenderId);
    builder.setCallback((data: PickerData) => {
      if (data.action === picker.Action.PICKED) resolve(data.docs ?? []);
      else if (data.action === picker.Action.CANCEL) resolve([]);
    });
    (builder.build() as { setVisible: (v: boolean) => void }).setVisible(true);
  });

  const doc = picked?.[0];
  if (!doc) return null;

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(doc.id)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    throw new Error('Không tải được sách đã chọn từ Google Drive. Vui lòng thử lại.');
  }
  const blob = await res.blob();
  return {
    file: new File([blob], doc.name, { type: doc.mimeType || blob.type }),
    driveFileId: doc.id,
    driveUrl: `https://drive.google.com/file/d/${doc.id}/view`,
  };
}
