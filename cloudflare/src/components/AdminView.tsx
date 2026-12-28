import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  auth,
  recordAdminActivity,
  signInWithGoogle,
  signOutAdmin,
} from '../lib/firebase';
import { apiUrl } from '../lib/api';
import { ingestDocument, type IngestProgress } from '../lib/ingest';
import { pickBookFromDrive } from '../lib/drivePicker';

interface AdminDocMeta {
  id: string;
  title: string;
  sourceType: 'pdf' | 'txt' | 'md' | 'text';
  isActive: boolean;
  status?: string;
  chunkCount: number;
  charCount: number;
  driveFileId?: string | null;
  driveUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AdminDocDetail extends AdminDocMeta {
  // Chi tai noi dung khi tai lieu nho; sach lon (hang trieu ky tu) khong
  // dua vao o soan thao de tranh treo trinh duyet khi doi ten.
  content: string | null;
}

interface KnowledgeSummary {
  totalDocuments: number;
  activeDocuments: number;
  totalChunks: number;
  totalChars: number;
  indexing: boolean;
}

interface SourceSchedule {
  enabled: boolean;
  dayOfWeek: number;
  hour: number;
  minute: number;
  topics: string[];
  lastRunAt: string | null;
}

// Ban dich tieng Viet cua ten sach pho bien, hien duoi ten goc de tien tra cuu.
function vietnameseBookTitle(title: string): string | null {
  const t = title.toLowerCase();
  if (t.includes("plumb")) return 'Sổ tay thuốc thú y Plumb';
  if (t.includes('bsava')) return 'Danh mục thuốc thú nhỏ BSAVA';
  if (t.includes('merck') || t.includes('msd veterinary')) return 'Cẩm nang thú y Merck/MSD';
  if (t.includes('woah') || t.includes('terrestrial code')) return 'Bộ luật sức khỏe động vật trên cạn WOAH';
  if (t.includes('wsava')) return 'Hướng dẫn toàn cầu WSAVA cho thú nhỏ';
  if (t.includes('green book') || t.includes('animal drugs')) return 'Sách thuốc động vật được phê duyệt FDA (Green Book)';
  return null;
}

const SOURCE_TOPIC_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'cho', label: 'Chó' },
  { id: 'meo', label: 'Mèo' },
  { id: 'chim', label: 'Chim' },
  { id: 'heo', label: 'Heo' },
  { id: 'gia_cam', label: 'Gia cầm' },
  { id: 'trau_bo', label: 'Trâu bò' },
  { id: 'ngua', label: 'Ngựa' },
  { id: 'thuy_san', label: 'Thủy sản' },
  { id: 'thuoc', label: 'Thuốc & vắc xin' },
];

interface SourceProposal {
  id: string;
  title: string;
  title_vi: string | null;
  source: string;
  url: string;
  published_at: string | null;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

interface AdminViewProps {
  onTotalLookupsChange: (nextTotal: number) => void;
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return iso;
  }
}

function formatSourceType(type: AdminDocMeta['sourceType']): string {
  switch (type) {
    case 'pdf':
      return 'PDF';
    case 'txt':
      return 'TXT';
    case 'md':
      return 'Markdown';
    default:
      return 'Văn bản';
  }
}

export function AdminView({ onTotalLookupsChange }: AdminViewProps) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [accessDeniedMessage, setAccessDeniedMessage] = useState<string | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  const [totalLookups, setTotalLookups] = useState<number>(0);
  const [summary, setSummary] = useState<KnowledgeSummary | null>(null);
  const [documents, setDocuments] = useState<AdminDocMeta[]>([]);
  const [searchTerm, setSearchTerm] = useState('');

  // Create form state
  const [activeTab, setActiveTab] = useState<'list' | 'add' | 'sources' | 'schedule' | 'stats'>('list');
  const [adminStats, setAdminStats] = useState<{
    topLookups: Array<{ question: string; cnt: number }>;
    notFoundLookups: Array<{ question: string; cnt: number }>;
    ingestToday: { documentsUpdated: number; chunks: number; estimatedRowsWritten: number; dailyLimit: number };
  } | null>(null);
  const [sourceSchedule, setSourceSchedule] = useState<SourceSchedule | null>(null);
  const [sourceProposals, setSourceProposals] = useState<SourceProposal[]>([]);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [inputMode, setInputMode] = useState<'file' | 'text'>('file');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [resumeDoc, setResumeDoc] = useState<{ id: string; title: string } | null>(null);
  const [pickedDriveFile, setPickedDriveFile] = useState<{
    driveFileId: string;
    driveUrl: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ingestProgress, setIngestProgress] = useState<IngestProgress | null>(null);

  // Edit modal state
  const [editingDoc, setEditingDoc] = useState<AdminDocDetail | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editFile, setEditFile] = useState<File | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation & status feedback
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const getBearerHeaders = useCallback(async (user: User): Promise<HeadersInit> => {
    const token = await user.getIdToken();
    return {
      Authorization: `Bearer ${token}`,
    };
  }, []);

  const loadSourceSchedule = useCallback(async () => {
    if (!firebaseUser) return;
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(apiUrl('/api/admin/source-schedule'), { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { schedule: SourceSchedule; proposals: SourceProposal[] };
      setSourceSchedule(data.schedule);
      setSourceProposals(data.proposals);
    } catch {
      // Giu nguyen man hinh neu khong tai duoc lich.
    }
  }, [firebaseUser, getBearerHeaders]);

  const saveSourceSchedule = async (patch: Partial<SourceSchedule>) => {
    if (!firebaseUser || !sourceSchedule) return;
    const next = { ...sourceSchedule, ...patch };
    setSourceSchedule(next);
    setScheduleBusy(true);
    try {
      const headers = {
        ...(await getBearerHeaders(firebaseUser)),
        'Content-Type': 'application/json',
      };
      const res = await fetch(apiUrl('/api/admin/source-schedule'), {
        method: 'PUT',
        headers,
        body: JSON.stringify(next),
      });
      if (res.ok) {
        const data = (await res.json()) as { schedule: SourceSchedule };
        setSourceSchedule(data.schedule);
        setFeedback({ type: 'success', message: 'Đã lưu lịch kiểm tra nguồn.' });
      }
    } finally {
      setScheduleBusy(false);
    }
  };

  const loadAdminStats = async () => {
    if (!firebaseUser) return;
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(apiUrl('/api/admin/stats'), { headers });
      if (res.ok) setAdminStats(await res.json());
    } catch {
      // Bo qua.
    }
  };

  const checkSourcesNow = async () => {
    if (!firebaseUser) return;
    setScheduleBusy(true);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(apiUrl('/api/admin/source-schedule/check'), { method: 'POST', headers });
      const data = (await res.json()) as {
        added?: number;
        schedule?: SourceSchedule;
        proposals?: SourceProposal[];
        error?: string;
      };
      if (res.ok) {
        if (data.schedule) setSourceSchedule(data.schedule);
        if (data.proposals) setSourceProposals(data.proposals);
        setFeedback({
          type: 'success',
          message: `Đã kiểm tra nguồn mở, thêm ${data.added ?? 0} đề xuất mới vào hàng chờ duyệt.`,
        });
      } else {
        setFeedback({ type: 'error', message: data.error || 'Kiểm tra nguồn thất bại.' });
      }
    } finally {
      setScheduleBusy(false);
    }
  };

  const setProposalStatus = async (id: string, status: SourceProposal['status']) => {
    if (!firebaseUser) return;
    const headers = {
      ...(await getBearerHeaders(firebaseUser)),
      'Content-Type': 'application/json',
    };
    const res = await fetch(apiUrl(`/api/admin/source-proposals/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      const data = (await res.json()) as { proposals: SourceProposal[] };
      setSourceProposals(data.proposals);
    }
  };

  const fetchAdminData = useCallback(
    async (user: User) => {
      setLoadingDashboard(true);
      setAccessDeniedMessage(null);
      setAuthError(null);

      try {
        const headers = await getBearerHeaders(user);
        const meRes = await fetch(apiUrl('/api/admin/me'), { headers });
        const meData = (await meRes.json()) as {
          admin?: { email: string; name: string; uid: string };
          totalLookups?: number;
          summary?: KnowledgeSummary;
          error?: string;
        };

        if (meRes.status === 403 || meRes.status === 401) {
          setVerifiedEmail(null);
          setAccessDeniedMessage(
            meData.error || 'Tài khoản này không có quyền truy cập khu vực quản trị.'
          );
          return;
        }

        if (!meRes.ok || !meData.admin) {
          setAuthError(meData.error || 'Không thể xác thực quyền quản trị.');
          return;
        }

        setVerifiedEmail(meData.admin.email);
        if (typeof meData.totalLookups === 'number') {
          setTotalLookups(meData.totalLookups);
          onTotalLookupsChange(meData.totalLookups);
        }
        if (meData.summary) {
          setSummary(meData.summary);
        }

        const docsRes = await fetch(apiUrl('/api/admin/documents'), { headers });
        if (docsRes.ok) {
          const docsData = (await docsRes.json()) as {
            documents: AdminDocMeta[];
            totalLookups: number;
            summary: KnowledgeSummary;
          };
          setDocuments(docsData.documents);
          setTotalLookups(docsData.totalLookups);
          onTotalLookupsChange(docsData.totalLookups);
          setSummary(docsData.summary);
        }
      } catch {
        setAuthError('Không thể kết nối máy chủ để xác thực quản trị.');
      } finally {
        setLoadingDashboard(false);
      }
    },
    [getBearerHeaders, onTotalLookupsChange]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        void fetchAdminData(user);
      } else {
        setVerifiedEmail(null);
        setAccessDeniedMessage(null);
        setDocuments([]);
      }
    });
    return unsubscribe;
  }, [fetchAdminData]);

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    setAccessDeniedMessage(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const message =
        err instanceof Error && err.message.includes('popup-closed-by-user')
          ? 'Bạn đã đóng cửa sổ đăng nhập.'
          : 'Đăng nhập Google không thành công. Vui lòng thử lại.';
      setAuthError(message);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAdmin();
    setVerifiedEmail(null);
    setAccessDeniedMessage(null);
    setDocuments([]);
    setFeedback(null);
  };

  const handleCreateDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;

    setFeedback(null);

    if (inputMode === 'file' && !selectedFile) {
      setFeedback({ type: 'error', message: 'Vui lòng chọn tệp PDF, TXT hoặc Markdown để tải lên.' });
      return;
    }

    if (inputMode === 'text') {
      if (!newTitle.trim()) {
        setFeedback({ type: 'error', message: 'Vui lòng nhập tiêu đề tài liệu.' });
        return;
      }
      if (newContent.trim().length < 10) {
        setFeedback({ type: 'error', message: 'Nội dung văn bản cần có ít nhất 10 ký tự.' });
        return;
      }
    }

    setSubmitting(true);
    setIngestProgress(null);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      // Ban Cloudflare: boc PDF + cat doan ngay trong trinh duyet, gui theo lo len Worker/D1.
      const data = await ingestDocument({
        headers,
        title: newTitle.trim(),
        file: inputMode === 'file' ? selectedFile : null,
        existingDriveFile: pickedDriveFile ?? undefined,
        resumeDocId: resumeDoc?.id,
        textContent: inputMode === 'text' ? newContent : undefined,
        onProgress: setIngestProgress,
      }) as { document?: AdminDocMeta; summary?: KnowledgeSummary; error?: string; driveWarning?: string };

      if (!data.document) {
        setFeedback({
          type: 'error',
          message: data.error || 'Không thể thêm tài liệu mới.',
        });
        return;
      }

      setDocuments((prev) => [data.document!, ...prev]);
      if (data.summary) {
        setSummary(data.summary);
      }

      void recordAdminActivity(
        'document_added',
        `Thêm tài liệu mới (${formatSourceType(data.document.sourceType)})`,
        data.summary?.activeDocuments ?? documents.length + 1
      );

      setNewTitle('');
      setNewContent('');
      setSelectedFile(null);
      setPickedDriveFile(null);
      setResumeDoc(null);
      setActiveTab('list');
      setFeedback({
        type: 'success',
        message:
          'Đã cập nhật tài liệu mới vào kho dữ liệu. Nội dung mới được áp dụng ngay cho các lượt tra cứu tiếp theo.' +
          (data.driveWarning ? ` Lưu ý: ${data.driveWarning}` : ''),
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Lỗi kết nối khi tải tài liệu lên máy chủ.',
      });
    } finally {
      setSubmitting(false);
      setIngestProgress(null);
    }
  };

  const handleOpenEdit = async (docMeta: AdminDocMeta) => {
    if (!firebaseUser) return;
    setFeedback(null);
    setEditTitle(docMeta.title);
    setEditFile(null);
    // Sach lon: mo ngay bang thong tin da co, khong tai toan van (treo may).
    // Chi tai noi dung de sua truc tiep khi tai lieu nho.
    if (docMeta.charCount > 150000) {
      setEditingDoc({ ...docMeta, content: null });
      setEditContent('');
      return;
    }
    setLoadingEditId(docMeta.id);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(apiUrl(`/api/admin/documents/${encodeURIComponent(docMeta.id)}`), { headers });
      const data = (await res.json()) as { document?: AdminDocDetail; error?: string };
      if (!res.ok || !data.document) {
        setFeedback({ type: 'error', message: data.error || 'Không thể mở nội dung tài liệu.' });
        return;
      }
      setEditingDoc(data.document);
      setEditTitle(data.document.title);
      setEditContent(data.document.content ?? '');
    } catch {
      setFeedback({ type: 'error', message: 'Không thể tải nội dung tài liệu.' });
    } finally {
      setLoadingEditId(null);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !editingDoc) return;

    setSavingEdit(true);
    setFeedback(null);
    setIngestProgress(null);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      let data: { document?: AdminDocMeta; summary?: KnowledgeSummary; error?: string; driveWarning?: string };

      if (editFile || (editingDoc.content !== null && editContent.trim() !== editingDoc.content.trim())) {
        // Thay noi dung: boc/cat doan trong trinh duyet, gui theo lo (giong luc them moi).
        data = await ingestDocument({
          headers,
          title: editTitle.trim(),
          file: editFile,
          textContent: editFile ? undefined : editContent,
          existingDocId: editingDoc.id,
          isActive: editingDoc.isActive,
          onProgress: setIngestProgress,
        }) as { document?: AdminDocMeta; summary?: KnowledgeSummary; error?: string; driveWarning?: string };
      } else {
        // Chi doi tieu de: cap nhat nhe, khong nap lai noi dung.
        const res = await fetch(apiUrl(`/api/admin/documents/${encodeURIComponent(editingDoc.id)}`), {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: editTitle.trim() }),
        });
        data = (await res.json()) as { document?: AdminDocMeta; summary?: KnowledgeSummary; error?: string };
        if (!res.ok) {
          setFeedback({ type: 'error', message: data.error || 'Không thể lưu thay đổi.' });
          return;
        }
      }

      if (!data.document) {
        setFeedback({ type: 'error', message: data.error || 'Không thể lưu thay đổi.' });
        return;
      }

      setDocuments((prev) => prev.map((d) => (d.id === data.document!.id ? data.document! : d)));
      if (data.summary) setSummary(data.summary);

      void recordAdminActivity(
        'document_updated',
        `Cập nhật nội dung tài liệu (${data.document.chunkCount} đoạn)`,
        data.summary?.activeDocuments ?? documents.length
      );

      setEditingDoc(null);
      setFeedback({
        type: 'success',
        message:
          'Đã lưu thay đổi và tái lập chỉ mục thành công.' +
          (data.driveWarning ? ` Lưu ý: ${data.driveWarning}` : ''),
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Lỗi kết nối khi cập nhật tài liệu.',
      });
    } finally {
      setSavingEdit(false);
      setIngestProgress(null);
    }
  };

  const handleToggleActive = async (docMeta: AdminDocMeta) => {
    if (!firebaseUser) return;
    setBusyDocId(docMeta.id);
    setFeedback(null);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(
        apiUrl(`/api/admin/documents/${encodeURIComponent(docMeta.id)}/toggle`),
        {
          method: 'PATCH',
          headers,
        }
      );
      const data = (await res.json()) as {
        document?: AdminDocMeta;
        summary?: KnowledgeSummary;
        error?: string;
      };
      if (!res.ok || !data.document) {
        setFeedback({ type: 'error', message: data.error || 'Không thể đổi trạng thái tài liệu.' });
        return;
      }
      setDocuments((prev) => prev.map((d) => (d.id === data.document!.id ? data.document! : d)));
      if (data.summary) setSummary(data.summary);

      void recordAdminActivity(
        'document_toggled',
        data.document.isActive ? 'Kích hoạt lại tài liệu trong kho' : 'Tạm ẩn tài liệu khỏi kho tra cứu',
        data.summary?.activeDocuments ?? 0
      );
    } catch {
      setFeedback({ type: 'error', message: 'Lỗi kết nối khi cập nhật trạng thái.' });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    if (!firebaseUser) return;
    setBusyDocId(docId);
    setFeedback(null);
    try {
      const headers = await getBearerHeaders(firebaseUser);
      const res = await fetch(apiUrl(`/api/admin/documents/${encodeURIComponent(docId)}`), {
        method: 'DELETE',
        headers,
      });
      const data = (await res.json()) as {
        deleted?: boolean;
        summary?: KnowledgeSummary;
        error?: string;
      };
      if (!res.ok || !data.deleted) {
        setFeedback({ type: 'error', message: data.error || 'Không thể xóa tài liệu.' });
        return;
      }
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      if (data.summary) setSummary(data.summary);
      setConfirmDeleteId(null);

      void recordAdminActivity(
        'document_deleted',
        'Xóa một tài liệu khỏi kho dữ liệu',
        data.summary?.activeDocuments ?? 0
      );

      setFeedback({
        type: 'success',
        message: 'Đã xóa tài liệu khỏi kho dữ liệu tra cứu.',
      });
    } catch {
      setFeedback({ type: 'error', message: 'Lỗi kết nối khi xóa tài liệu.' });
    } finally {
      setBusyDocId(null);
    }
  };

  if (!authReady || (firebaseUser && loadingDashboard && !verifiedEmail && !accessDeniedMessage)) {
    return (
      <div className="max-w-5xl mx-auto px-2 sm:px-6 py-16 pb-28 md:pb-16 flex flex-col items-center justify-center">
        <Loader2 className="w-6 h-6 text-[#0F766E] animate-spin" />
        <p className="mt-3 text-sm text-slate-600">Đang kiểm tra phiên đăng nhập quản trị…</p>
      </div>
    );
  }

  // Gate 1: Not signed in
  if (!firebaseUser) {
    return (
      <div className="max-w-md mx-auto px-1 sm:px-6 py-10 sm:py-20 pb-28 md:pb-20">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <div className="flex items-center gap-2.5 text-[#0F766E]">
            <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-wide">Khu vực quản trị</span>
          </div>
          <h1 className="mt-3 text-xl sm:text-2xl font-bold text-slate-900">Đăng nhập quản trị viên</h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Vui lòng đăng nhập bằng tài khoản Google đã được cấp quyền quản trị để cập nhật kho tài liệu và theo dõi tổng lượt tra cứu.
          </p>

          {authError && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="button"
            disabled={authLoading}
            onClick={() => void handleGoogleSignIn()}
            className="mt-6 w-full inline-flex items-center justify-center gap-2.5 min-h-[48px] px-5 py-2.5 rounded-xl sm:rounded-lg bg-[#0F766E] text-white text-sm font-semibold hover:bg-[#115E59] disabled:opacity-70 transition-colors cursor-pointer"
          >
            {authLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Đang đăng nhập…</span>
              </>
            ) : (
              <span>Đăng nhập bằng Google</span>
            )}
          </button>
        </div>
      </div>
    );
  }

  // Gate 2: Signed in, but server rejected admin privileges
  if (accessDeniedMessage || !verifiedEmail) {
    return (
      <div className="max-w-md mx-auto px-1 sm:px-6 py-10 sm:py-20 pb-28 md:pb-20">
        <div className="bg-white border border-red-200 rounded-xl p-6 sm:p-8">
          <div className="flex items-center gap-2 text-red-700">
            <AlertCircle className="w-5 h-5" aria-hidden="true" />
            <span className="text-sm font-semibold">Không có quyền quản trị</span>
          </div>
          <p className="mt-3 text-sm text-slate-700 leading-relaxed">
            {accessDeniedMessage || authError || 'Tài khoản này không được phép truy cập khu vực quản trị.'}
          </p>
          <p className="mt-2 text-xs text-slate-500 break-words">
            Đang đăng nhập: <span className="font-medium text-slate-700">{firebaseUser.email}</span>
          </p>

          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="mt-6 w-full inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-xl sm:rounded-lg border border-slate-300 text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>Đăng xuất để đổi tài khoản</span>
          </button>
        </div>
      </div>
    );
  }

  const filteredDocs = documents.filter((docMeta) =>
    docMeta.title.toLowerCase().includes(searchTerm.trim().toLowerCase())
  );

  return (
    <div className="max-w-5xl mx-auto px-0 sm:px-6 py-4 sm:py-10 pb-[calc(6.5rem+env(safe-area-inset-bottom))] md:pb-14">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Quản trị kho tài liệu
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Quản trị viên: <span className="font-medium text-slate-800">{verifiedEmail}</span>
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => void fetchAdminData(firebaseUser)}
            disabled={loadingDashboard}
            className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingDashboard ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:text-red-700 hover:border-red-200 transition-colors whitespace-nowrap cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </div>

      {/* Metrics Grid */}
      <section className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4" aria-label="Thống kê hệ thống">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Tổng lượt tra cứu thành công</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {new Intl.NumberFormat('vi-VN').format(totalLookups)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">Tính chung cho toàn bộ người dùng</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Tài liệu đang áp dụng</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {summary ? `${summary.activeDocuments} / ${summary.totalDocuments}` : '0 / 0'}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">Lưu trữ riêng hoàn toàn phía máy chủ</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Đoạn nội dung đã lập chỉ mục</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-900">
            {summary ? new Intl.NumberFormat('vi-VN').format(summary.totalChunks) : '0'}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {summary?.indexing
              ? 'Đang hoàn tất lập chỉ mục tài liệu nền…'
              : 'Áp dụng ngay cho các lượt tra cứu mới'}
          </p>
        </div>
      </section>

      {/* Status Notification */}
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`mt-6 p-4 rounded-xl border flex items-start justify-between gap-3 text-sm ${
            feedback.type === 'success'
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-red-50/70 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Đóng thông báo"
            className="text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Segmented Control: List vs Add */}
      <div className="mt-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setActiveTab('list')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'list'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Kho tài liệu ({documents.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('add')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'add'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Plus className="w-4 h-4" />
            <span>Thêm tài liệu</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sources')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'sources'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Nguồn sách nên nạp
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('schedule');
              void loadSourceSchedule();
            }}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'schedule'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Lịch kiểm tra nguồn
            {sourceProposals.filter((p) => p.status === 'pending').length > 0 &&
              ` (${sourceProposals.filter((p) => p.status === 'pending').length} chờ duyệt)`}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('stats');
              void loadAdminStats();
            }}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'stats'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Thống kê & hạn mức
          </button>
        </div>

        {activeTab === 'list' && (
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Lọc theo tiêu đề tài liệu..."
            className="w-full sm:w-72 min-h-[40px] px-3.5 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0F766E]"
          />
        )}
      </div>

      {activeTab === 'stats' && (
        <section className="mt-6 bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Thống kê tra cứu & hạn mức nạp</h2>
            <p className="mt-1 text-sm text-slate-600">
              Chỉ quản trị thấy mục này. Hạn mức ghi D1 miễn phí: 100.000 dòng/ngày, hồi lại 7 giờ sáng giờ Việt Nam.
            </p>
          </div>
          {!adminStats ? (
            <p className="text-sm text-slate-600">Đang tải thống kê…</p>
          ) : (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                <div className="text-sm font-semibold text-amber-950">
                  Ước tính lượt ghi hôm nay: {new Intl.NumberFormat('vi-VN').format(adminStats.ingestToday.estimatedRowsWritten)} / {new Intl.NumberFormat('vi-VN').format(adminStats.ingestToday.dailyLimit)} dòng
                </div>
                <div className="mt-2 h-2 rounded-full bg-amber-100 overflow-hidden">
                  <div
                    className="h-full bg-amber-600"
                    style={{ width: `${Math.min(100, (adminStats.ingestToday.estimatedRowsWritten / adminStats.ingestToday.dailyLimit) * 100)}%` }}
                  />
                </div>
                <p className="mt-2 text-xs text-amber-900">
                  Tính từ {adminStats.ingestToday.documentsUpdated} tài liệu cập nhật hôm nay ({new Intl.NumberFormat('vi-VN').format(adminStats.ingestToday.chunks)} đoạn, mỗi đoạn ước tính 4 dòng ghi kèm chỉ mục).
                  {adminStats.ingestToday.estimatedRowsWritten > 70000
                    ? ' Đã gần trần — nên giãn nạp sách lớn sang ngày mai hoặc dùng Nạp tiếp dở dang.'
                    : ' Còn thoải mái để nạp thêm sách vừa.'}
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Tra nhiều nhất (có kết quả)</h3>
                  {adminStats.topLookups.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-600">Chưa có dữ liệu thống kê mới.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                      {adminStats.topLookups.map((row) => (
                        <li key={row.question} className="flex justify-between gap-3">
                          <span className="min-w-0 break-words">{row.question}</span>
                          <span className="font-mono tabular-nums">{row.cnt}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Tra không ra kết quả (gợi ý sách còn thiếu)</h3>
                  {adminStats.notFoundLookups.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-600">Chưa ghi nhận lượt tra không ra kết quả.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                      {adminStats.notFoundLookups.map((row) => (
                        <li key={row.question} className="flex justify-between gap-3">
                          <span className="min-w-0 break-words">{row.question}</span>
                          <span className="font-mono tabular-nums">{row.cnt}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {/* Source list: chi hien trong quan tri cua admin */}
      {activeTab === 'sources' && (
        <section className="mt-6 bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Nguồn sách và thứ tự nên nạp</h2>
            <p className="mt-1 text-sm text-slate-600">
              Chỉ nạp tài liệu có quyền sử dụng hợp lệ. Đặt tên tài liệu đúng tên sách + phiên bản/năm,
              không để tên chung chung, vì kết quả tra cứu hiện nguồn theo tên này.
            </p>
          </div>
          {[
            {
              title: 'Đã có trong kho — giữ làm lõi thuốc',
              items: [
                "Plumb's Veterinary Drug Handbook 7th Edition — chuyên khảo thuốc, liều mọi loài.",
                'BSAVA Small Animal Formulary 8th Edition — liều chó mèo, dạng bào chế.',
              ],
            },
            {
              title: 'Đợt 1 — phác đồ bệnh và dịch tễ',
              items: [
                'Merck/MSD Veterinary Manual — bệnh, chẩn đoán, điều trị mọi loài; nạp theo chương cần thiết.',
                'WOAH Terrestrial Code + Manual of Diagnostic Tests and Vaccines — dịch tễ, kiểm dịch, xét nghiệm, vắc xin.',
                'WSAVA Global Guidelines — hướng dẫn thú nhỏ cập nhật.',
                'Văn bản Cục Chăn nuôi và Thú y / Bộ Nông nghiệp và Môi trường — quy định, quy trình Việt Nam.',
              ],
            },
            {
              title: 'Sách phác đồ điều trị chó mèo — cho mục Tra phác đồ',
              items: [
                'Giáo trình Bệnh của chó mèo (NXB Học viện Nông nghiệp, 2025) — nạp trước, tiếng Việt.',
                'Giáo trình Kỹ thuật nuôi và phòng trị bệnh cho chó, mèo (CĐ Kỹ thuật Công-Nông nghiệp Quảng Trị) — phác đồ truyền nhiễm, nội khoa, ký sinh trùng, ngoại khoa.',
                'Sách Nội khoa lâm sàng Chó & Mèo — nguồn bản mẫu đang dùng, nạp bản hợp lệ.',
                'Giáo trình Chẩn đoán bệnh trong thú y (NXB Học viện Nông nghiệp, 2026) — bổ trợ chẩn đoán, siêu âm/X-quang chó mèo.',
                'Small Animal Internal Medicine (Nelson & Couto) — Nội khoa thú nhỏ.',
                'Textbook of Veterinary Internal Medicine (Ettinger & Feldman) — Giáo trình nội khoa thú y.',
                'BSAVA Manual of Canine and Feline Gastroenterology — Sổ tay BSAVA bệnh tiêu hóa chó mèo; cùng dòng còn cấp cứu, da liễu, tim mạch.',
                'Merck Veterinary Manual (chương chó mèo) — Cẩm nang thú y Merck, đọc mở trực tuyến.',
                'WSAVA Global Guidelines — Hướng dẫn toàn cầu WSAVA: tiêm phòng, dinh dưỡng, đau, nha khoa.',
              ],
            },
            {
              title: 'Đợt 2 — thuốc và đối chiếu',
              items: [
                'Animal Drugs @ FDA (Green Book) — hoạt chất, dạng bào chế, loài được phê duyệt.',
                'IVIS eBooks và kỷ yếu hội nghị — chuyên đề sâu theo loài/bệnh (đăng ký miễn phí).',
                'Giáo trình Dược lý học thú y — nhóm thuốc, cơ chế, tiếng Việt (bản hợp lệ).',
              ],
            },
            {
              title: 'Đợt 3 — chăn nuôi địa phương, tiếng Việt',
              items: [
                'Giáo trình/bài giảng Học viện Nông nghiệp Việt Nam, ĐH Nông Lâm TP.HCM, ĐH Cần Thơ — bệnh heo, gia cầm, trâu bò.',
                'Tài liệu FAO — chăn nuôi, kiểm soát giết mổ, an toàn sinh học.',
                'Bài báo mở Frontiers in Veterinary Science, BMC Veterinary Research, PubMed Central — nạp theo chủ đề.',
              ],
            },
          ].map((group) => (
            <div key={group.title}>
              <h3 className="text-sm font-semibold text-slate-900">{group.title}</h3>
              <ul className="mt-2 space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                {group.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
          <p className="text-xs text-slate-500">
            Trước khi nạp: PDF có lớp chữ, sách lớn hệ thống tự tách từng phần khi nạp, ghi đúng tên sách và năm;
            nạp xong tra thử 2–3 thuốc/bệnh mẫu và đối chiếu số trang nguồn.
          </p>
        </section>
      )}

      {/* Lich kiem tra nguon + hang cho duyet: chi trong quan tri admin */}
      {activeTab === 'schedule' && (
        <section className="mt-6 bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Lịch kiểm tra nguồn mới</h2>
            <p className="mt-1 text-sm text-slate-600">
              Hệ thống tự kiểm tra nguồn mở (tạp chí thú y mở) theo lịch, đưa tài liệu mới vào hàng chờ
              bên dưới. Không tự nạp vào kho — duyệt xong mới xử lý nạp.
            </p>
          </div>
          {sourceSchedule && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-700 pb-2">
                <input
                  type="checkbox"
                  checked={sourceSchedule.enabled}
                  disabled={scheduleBusy}
                  onChange={(e) => void saveSourceSchedule({ enabled: e.target.checked })}
                  className="w-4 h-4 accent-[#0F766E]"
                />
                Bật kiểm tra tự động
              </label>
              <label className="text-sm text-slate-700">
                Thứ
                <select
                  value={sourceSchedule.dayOfWeek}
                  disabled={scheduleBusy}
                  onChange={(e) => void saveSourceSchedule({ dayOfWeek: Number(e.target.value) })}
                  className="mt-1 block min-h-[40px] px-3 py-2 bg-white border border-slate-200 rounded-lg"
                >
                  {['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'].map(
                    (label, i) => (
                      <option key={label} value={i}>
                        {label}
                      </option>
                    )
                  )}
                </select>
              </label>
              <label className="text-sm text-slate-700">
                Giờ (giờ Việt Nam)
                <select
                  value={sourceSchedule.hour}
                  disabled={scheduleBusy}
                  onChange={(e) => void saveSourceSchedule({ hour: Number(e.target.value) })}
                  className="mt-1 block min-h-[40px] px-3 py-2 bg-white border border-slate-200 rounded-lg"
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={scheduleBusy}
                onClick={() => void checkSourcesNow()}
                className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-[#0F766E] rounded-lg disabled:opacity-60 cursor-pointer"
              >
                {scheduleBusy ? 'Đang kiểm tra…' : 'Kiểm tra ngay'}
              </button>
              {sourceSchedule.lastRunAt && (
                <p className="text-xs text-slate-500 pb-2">
                  Lần kiểm tra gần nhất: {formatDateTime(sourceSchedule.lastRunAt)}
                </p>
              )}
            </div>
          )}
          {sourceSchedule && (
            <div>
              <p className="text-sm font-medium text-slate-700">
                Nội dung sách/tài liệu điều trị bệnh theo loài muốn tìm
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Chọn loài để chỉ nhận tài liệu điều trị bệnh của loài đó. Không chọn loài nào thì nhận tất cả.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {SOURCE_TOPIC_OPTIONS.map((opt) => {
                  const checked = sourceSchedule.topics.includes(opt.id);
                  return (
                    <label
                      key={opt.id}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-full border cursor-pointer ${
                        checked
                          ? 'bg-[#0F766E] text-white border-[#0F766E]'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={scheduleBusy}
                        onChange={(e) =>
                          void saveSourceSchedule({
                            topics: e.target.checked
                              ? [...sourceSchedule.topics, opt.id]
                              : sourceSchedule.topics.filter((t) => t !== opt.id),
                          })
                        }
                        className="w-3.5 h-3.5 accent-white"
                      />
                      {opt.label}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          {!sourceSchedule && <p className="text-sm text-slate-500">Đang tải lịch…</p>}

          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Tài liệu mới chờ duyệt ({sourceProposals.filter((p) => p.status === 'pending').length})
            </h3>
            {sourceProposals.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">
                Chưa có đề xuất nào. Bấm "Kiểm tra ngay" hoặc chờ lịch tự động.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {sourceProposals.map((p) => (
                  <li key={p.id} className="py-3 flex flex-col sm:flex-row sm:items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-medium text-[#0F766E] hover:underline break-words"
                      >
                        {p.title}
                      </a>
                      {p.title_vi && (
                        <p className="mt-0.5 text-sm text-slate-600 italic">{p.title_vi}</p>
                      )}
                      <p className="mt-0.5 text-xs text-slate-500">
                        {p.source}
                        {p.published_at ? ` · ${p.published_at}` : ''} ·{' '}
                        {p.status === 'pending'
                          ? 'Chờ duyệt'
                          : p.status === 'approved'
                            ? 'Đã duyệt — chờ nạp'
                            : 'Đã bỏ qua'}
                      </p>
                    </div>
                    {p.status === 'pending' && (
                      <div className="flex gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void setProposalStatus(p.id, 'approved')}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
                        >
                          Duyệt nạp
                        </button>
                        <button
                          type="button"
                          onClick={() => void setProposalStatus(p.id, 'rejected')}
                          className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg cursor-pointer"
                        >
                          Bỏ qua
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {/* Add Document Panel */}
      {activeTab === 'add' && (
        <section className="mt-6 bg-white border border-slate-200 rounded-xl p-6 sm:p-7">
          <h2 className="text-lg font-semibold text-slate-900">Bổ sung tài liệu vào kho tra cứu</h2>
          <p className="mt-1 text-sm text-slate-600">
            Nội dung tải lên chỉ được xử lý trên máy chủ để trả lời câu hỏi, không bao giờ hiển thị tên tệp hay cho phép tải xuống ở trang tra cứu.
          </p>

          <div className="mt-5 inline-flex items-center p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setInputMode('file')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                inputMode === 'file' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Tải tệp (PDF, TXT, MD)
            </button>
            <button
              type="button"
              onClick={() => setInputMode('text')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                inputMode === 'text' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Nhập văn bản trực tiếp
            </button>
          </div>

          <form onSubmit={handleCreateDocument} className="mt-5 space-y-5">
            <div>
              <label htmlFor="doc-title" className="block text-sm font-medium text-slate-800">
                Tiêu đề quản lý nội bộ {inputMode === 'file' ? '(tùy chọn)' : '(bắt buộc)'}
              </label>
              <input
                id="doc-title"
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                maxLength={160}
                placeholder="Ví dụ: Quy định vận hành 2026 hoặc Tài liệu chuyên môn 05"
                className="mt-1.5 w-full min-h-[42px] px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
              />
            </div>

            {inputMode === 'file' ? (
              <div>
                <label htmlFor="doc-file" className="block text-sm font-medium text-slate-800">
                  Chọn tệp tài liệu (sách lớn hệ thống tự tách khi nạp)
                </label>
                <div className="mt-1.5 border border-dashed border-slate-300 rounded-xl p-6 text-center bg-slate-50/50">
                  <Upload className="w-6 h-6 text-slate-400 mx-auto" />
                  <p className="mt-2 text-sm text-slate-700">
                    {selectedFile ? (
                      <span className="font-medium text-[#0F766E]">
                        Đã chọn: {selectedFile.name} ({(selectedFile.size / 1024).toFixed(1)} KB)
                      </span>
                    ) : (
                      'Chọn tệp định dạng .pdf, .txt hoặc .md từ thiết bị'
                    )}
                  </p>
                  <label
                    htmlFor="doc-file"
                    className="mt-3 inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Chọn tệp
                  </label>
                  <input
                    id="doc-file"
                    type="file"
                    accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                    onChange={(e) => {
                      setSelectedFile(e.target.files?.[0] ?? null);
                      setPickedDriveFile(null);
                    }}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const picked = await pickBookFromDrive();
                        if (picked) {
                          setSelectedFile(picked.file);
                          setPickedDriveFile({
                            driveFileId: picked.driveFileId,
                            driveUrl: picked.driveUrl,
                          });
                          if (!newTitle.trim()) {
                            setNewTitle(picked.file.name.replace(/\.(pdf|txt|md)$/i, ''));
                          }
                          setFeedback({
                            type: 'success',
                            message: `Đã chọn sách từ Google Drive: ${picked.file.name}. File gốc giữ nguyên trên Drive, không tải lên lại. Bấm nạp để đưa vào kho.`,
                          });
                        }
                      } catch (err) {
                        setFeedback({
                          type: 'error',
                          message:
                            err instanceof Error
                              ? err.message
                              : 'Không chọn được sách từ Google Drive.',
                        });
                      }
                    }}
                    className="mt-3 ml-2 inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] text-sm font-medium text-white hover:bg-[#115E59] transition-colors cursor-pointer"
                  >
                    Chọn sách từ Google Drive
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="doc-content" className="block text-sm font-medium text-slate-800">
                  Nội dung tài liệu
                </label>
                <textarea
                  id="doc-content"
                  rows={10}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Dán hoặc nhập đầy đủ thông tin, số liệu, định mức, ngày tháng và đơn vị tính..."
                  className="mt-1.5 w-full p-3.5 text-sm leading-relaxed bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                />
              </div>
            )}

            {ingestProgress && (
              <div role="status" className="rounded-lg bg-teal-50 border border-teal-100 p-3">
                <p className="text-xs text-teal-900">{ingestProgress.message}</p>
                <div className="mt-2 h-2 rounded-full bg-teal-100 overflow-hidden">
                  <div
                    className="h-full bg-[#0F766E] transition-all"
                    style={{ width: `${ingestProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setActiveTab('list')}
                className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 min-h-[42px] px-5 py-2 rounded-lg bg-[#0F766E] text-white text-sm font-semibold hover:bg-[#115E59] disabled:opacity-70 transition-colors cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang xử lý & lập chỉ mục…</span>
                  </>
                ) : (
                  <span>{resumeDoc ? 'Nạp tiếp sách dở dang' : 'Lưu vào kho dữ liệu'}</span>
                )}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Documents List */}
      {activeTab === 'list' && (
        <section className="mt-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredDocs.length === 0 ? (
            <div className="p-10 text-center">
              <FileText className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="mt-3 text-sm font-medium text-slate-900">
                {documents.length === 0
                  ? 'Kho tài liệu hiện chưa có mục nào'
                  : 'Không có tài liệu phù hợp với từ khóa lọc'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {documents.length === 0
                  ? 'Nhấn "Thêm tài liệu" để tải lên tệp PDF, TXT, Markdown hoặc nhập văn bản trực tiếp.'
                  : 'Thử xóa từ khóa lọc để xem toàn bộ kho tài liệu.'}
              </p>
              {documents.length === 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('add')}
                  className="mt-4 inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59] transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Thêm tài liệu đầu tiên</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Tiêu đề quản lý</th>
                    <th className="py-3 px-4">Định dạng</th>
                    <th className="py-3 px-4 text-right">Đoạn</th>
                    <th className="py-3 px-4 text-right">Ký tự</th>
                    <th className="py-3 px-4">Trạng thái</th>
                    <th className="py-3 px-4">Cập nhật</th>
                    <th className="py-3 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredDocs.map((docMeta) => {
                    const isBusy = busyDocId === docMeta.id || loadingEditId === docMeta.id;
                    return (
                      <tr key={docMeta.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3.5 px-4 font-medium text-slate-900 max-w-xs">
                          <span className="block truncate">{docMeta.title}</span>
                          {vietnameseBookTitle(docMeta.title) && (
                            <span className="block truncate text-xs font-normal italic text-slate-500">
                              {vietnameseBookTitle(docMeta.title)}
                            </span>
                          )}
                          {docMeta.driveUrl && (
                            <a
                              href={docMeta.driveUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 inline-block text-xs font-normal text-[#0F766E] hover:underline"
                            >
                              Mở file gốc trên Drive
                            </a>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 whitespace-nowrap">
                          {formatSourceType(docMeta.sourceType)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {new Intl.NumberFormat('vi-VN').format(docMeta.chunkCount)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {new Intl.NumberFormat('vi-VN').format(docMeta.charCount)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`text-xs font-medium ${
                              docMeta.isActive ? 'text-[#15803D]' : 'text-slate-500'
                            }`}
                          >
                            {docMeta.status === 'uploading'
                              ? 'Nạp dở dang — chờ nạp tiếp'
                              : docMeta.isActive
                                ? 'Đang áp dụng'
                                : 'Tạm ẩn'}
                          </span>
                          {docMeta.status === 'uploading' && (
                            <button
                              type="button"
                              onClick={() => {
                                setResumeDoc({ id: docMeta.id, title: docMeta.title });
                                setNewTitle(docMeta.title);
                                setActiveTab('add');
                                setFeedback({
                                  type: 'success',
                                  message: `Chọn lại đúng file "${docMeta.title}" (từ máy hoặc Google Drive) rồi bấm "Nạp tiếp sách dở dang". Hệ thống chỉ nạp phần còn thiếu.`,
                                });
                              }}
                              className="mt-1 block px-2.5 py-1 rounded bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 cursor-pointer"
                            >
                              Nạp tiếp
                            </button>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                          {formatDateTime(docMeta.updatedAt)}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          {confirmDeleteId === docMeta.id ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteDocument(docMeta.id)}
                                className="px-2.5 py-1 rounded bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                              >
                                Xác nhận xóa
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2.5 py-1 rounded border border-slate-200 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleOpenEdit(docMeta)}
                                title="Chỉnh sửa nội dung"
                                className="p-2 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleActive(docMeta)}
                                title={docMeta.isActive ? 'Tạm ẩn khỏi tra cứu' : 'Kích hoạt lại'}
                                className="p-2 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                              >
                                {docMeta.isActive ? (
                                  <EyeOff className="w-4 h-4" />
                                ) : (
                                  <Eye className="w-4 h-4" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteId(docMeta.id)}
                                title="Xóa tài liệu"
                                className="p-2 rounded-md text-slate-600 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Edit Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-doc-heading"
        >
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-200">
              <h2 id="edit-doc-heading" className="text-lg font-semibold text-slate-900">
                Cập nhật tài liệu
              </h2>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                aria-label="Đóng"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="p-5 sm:p-6 space-y-4 overflow-y-auto">
              <div>
                <label htmlFor="edit-title" className="block text-sm font-medium text-slate-800">
                  Tiêu đề quản lý nội bộ
                </label>
                <input
                  id="edit-title"
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  maxLength={160}
                  required
                  className="mt-1.5 w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
                />
              </div>

              <div>
                <label htmlFor="edit-file" className="block text-sm font-medium text-slate-800">
                  Thay thế bằng tệp mới (tùy chọn: PDF, TXT, MD)
                </label>
                <input
                  id="edit-file"
                  type="file"
                  accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                  onChange={(e) => setEditFile(e.target.files?.[0] ?? null)}
                  className="mt-1.5 block w-full text-sm text-slate-600 file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border file:border-slate-300 file:bg-white file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
                />
              </div>

              {!editFile && editingDoc.content === null && (
                <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  Tài liệu lớn ({new Intl.NumberFormat('vi-VN').format(editingDoc.charCount)} ký tự) nên
                  không mở toàn văn để sửa trực tiếp. Nguyễn vẫn đổi tên tài liệu ở trên, hoặc chọn tệp
                  mới để thay thế nội dung.
                </p>
              )}

              {!editFile && editingDoc.content !== null && (
                <div>
                  <label htmlFor="edit-content" className="block text-sm font-medium text-slate-800">
                    Nội dung văn bản (áp dụng ngay sau khi lưu)
                  </label>
                  <textarea
                    id="edit-content"
                    rows={12}
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    required
                    className="mt-1.5 w-full p-3.5 text-base sm:text-sm leading-relaxed border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E] font-sans"
                  />
                </div>
              )}

              {ingestProgress && (
                <div role="status" className="rounded-lg bg-teal-50 border border-teal-100 p-3">
                  <p className="text-xs text-teal-900">{ingestProgress.message}</p>
                  <div className="mt-2 h-2 rounded-full bg-teal-100 overflow-hidden">
                    <div
                      className="h-full bg-[#0F766E] transition-all"
                      style={{ width: `${ingestProgress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingDoc(null)}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2 rounded-lg bg-[#0F766E] text-white text-sm font-semibold hover:bg-[#115E59] disabled:opacity-70 cursor-pointer"
                >
                  {savingEdit ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Đang lưu…</span>
                    </>
                  ) : (
                    <span>Lưu và áp dụng</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
