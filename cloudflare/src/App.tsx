import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, ClipboardList, Pill, ShieldCheck } from 'lucide-react';
import { AdminView } from './components/AdminView';
import { DrugLookupScreen } from './components/DrugLookupScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineNoticeBanner, PWAInstallButton } from './components/PWAInstallButton';
import { ProtocolLookupScreen } from './components/ProtocolLookupScreen';
import { apiUrl, isMissingNativeApiBaseUrl } from './lib/api';

type AppTab = 'protocol' | 'drug' | 'admin';

function resolveInitialTab(): AppTab {
  if (typeof window !== 'undefined') {
    if (window.location.pathname.endsWith('/admin')) {
      return 'admin';
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'thuoc') {
      return 'drug';
    }
    if (params.get('tab')==='phacdo') return 'protocol';
  }
  return 'drug';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>(() => resolveInitialTab());
  const [totalLookups, setTotalLookups] = useState<number | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);

  const loadStats = useCallback(async () => {
    if (isMissingNativeApiBaseUrl()) {
      setStatsError(true);
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/stats'), { cache: 'no-store' });
      if (!res.ok) {
        setStatsError(true);
        return;
      }
      const data = (await res.json()) as { totalLookups?: number };
      if (typeof data.totalLookups === 'number') {
        setTotalLookups(data.totalLookups);
        setStatsError(false);
      }
    } catch {
      setStatsError(true);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(resolveInitialTab());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const switchTab = (next: AppTab) => {
    setActiveTab(next);
    if (typeof window !== 'undefined') {
      const base = import.meta.env.BASE_URL;
      const targetUrl =
        next === 'admin' ? `${base}admin` : next === 'drug' ? `${base}?tab=thuoc` : `${base}?tab=phacdo`;
      const currentUrl = window.location.pathname + window.location.search;
      if (currentUrl !== targetUrl) {
        window.history.pushState(null, '', targetUrl);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <ErrorBoundary>
      <div className="min-h-dvh bg-[#F3FAF8] text-slate-900 flex flex-col overflow-x-clip">
        {/* Compact Top Bar: Brand + Navigation + PWA Install */}
        <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-teal-900/10 pt-[env(safe-area-inset-top)]">
          <div className="max-w-6xl mx-auto px-3.5 sm:px-6 pl-[max(0.875rem,env(safe-area-inset-left))] pr-[max(0.875rem,env(safe-area-inset-right))] h-14 flex items-center justify-between gap-2 sm:gap-4">
            <button
              type="button"
              onClick={() => switchTab('drug')}
              className="flex items-center gap-2 sm:gap-2.5 text-left min-w-0 min-h-[44px] cursor-pointer"
            >
              <div className="w-8 h-8 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                <BookOpen className="w-4 h-4" aria-hidden="true" />
              </div>
              <span className="font-display text-[13.5px] sm:text-[15px] font-bold tracking-tight text-slate-900 truncate">
                Tra cứu quy trình điều trị &amp; thuốc theo sách
              </span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <nav
                aria-label="Điều hướng chính"
                className="hidden md:flex items-center gap-1.5 p-1 bg-teal-50/80 border border-teal-900/10 rounded-xl shrink-0"
              >
                <button
                  type="button"
                  onClick={() => switchTab('drug')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'drug'
                      ? 'bg-white text-[#0f3d3e] shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Pill className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Tra thuốc &amp; liều</span>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('protocol')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab ==='protocol'
                      ? 'bg-white text-[#0f3d3e] shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ClipboardList className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Tra phác đồ</span>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('admin')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'admin'
                      ? 'bg-white text-[#0f3d3e] shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Quản trị tài liệu</span>
                </button>
              </nav>

              <PWAInstallButton />
            </div>
          </div>
          <OfflineNoticeBanner />
          {isMissingNativeApiBaseUrl() && (
            <div
              role="alert"
              className="bg-amber-50 border-b border-amber-200 text-amber-950 px-4 py-2 text-xs text-center"
            >
              Bản APK này chưa được cấu hình địa chỉ máy chủ HTTPS trong phần Kết nối.
            </div>
          )}
        </header>

        {/* Main Content */}
        <main className="flex-1 max-w-6xl w-full mx-auto px-3.5 sm:px-6 pl-[max(0.875rem,env(safe-area-inset-left))] pr-[max(0.875rem,env(safe-area-inset-right))] pt-4 sm:pt-7 min-w-0">
          {activeTab === 'protocol' && (
            <ProtocolLookupScreen
              totalLookups={totalLookups}
              statsError={statsError}
              onTotalLookupsChange={setTotalLookups}
            />
          )}
          {activeTab === 'drug' && (
            <DrugLookupScreen
              totalLookups={totalLookups}
              statsError={statsError}
              onTotalLookupsChange={setTotalLookups}
            />
          )}
          {activeTab === 'admin' && <AdminView onTotalLookupsChange={setTotalLookups} />}
        </main>


        <footer className="max-w-6xl w-full mx-auto px-3.5 sm:px-6 pt-6 pb-24 md:pb-8 text-center text-xs text-slate-500">
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <a
              href="https://github.com/QuanLyChanNuoi/apptracuusachthuy/releases/download/app-latest/TraCuuSachThuY-Android.apk"
              className="font-medium text-[#0F766E] hover:underline"
            >
              Tải APK Android
            </a>
            <a
              href="https://github.com/QuanLyChanNuoi/apptracuusachthuy/releases/download/app-latest/TraCuuSachThuY-Setup.exe"
              className="font-medium text-[#0F766E] hover:underline"
            >
              Tải bản PC
            </a>
            <button
              type="button"
              onClick={() => setShowIosGuide((v) => !v)}
              className="font-medium text-[#0F766E] hover:underline cursor-pointer"
            >
              Cài iPhone
            </button>
          </div>
          {showIosGuide && (
            <p className="mt-2">
              Trên iPhone: mở trang này bằng Safari, bấm nút Chia sẻ, chọn
              &ldquo;Thêm vào MH chính&rdquo; rồi bấm Thêm.
            </p>
          )}
        </footer>

        {/* Mobile Easy-Touch Bottom Navigation with Android Gesture Safe Area */}
        <nav
          aria-label="Điều hướng di động"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-teal-900/10 px-2 pb-[env(safe-area-inset-bottom)]"
        >
          <div className="h-16 grid grid-cols-3 gap-1 items-center">
            <button
              type="button"
              onClick={() => switchTab('drug')}
              className={`min-h-[48px] h-14 flex flex-col items-center justify-center gap-0.5 text-[11.5px] font-medium rounded-xl transition-colors cursor-pointer ${
                activeTab === 'drug'
                  ? 'text-[#0F766E] bg-teal-50/70 font-semibold'
                  : 'text-slate-600'
              }`}
            >
              <Pill className="w-[18px] h-[18px]" aria-hidden="true" />
              <span className="whitespace-nowrap">Tra thuốc &amp; liều</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('protocol')}
              className={`min-h-[48px] h-14 flex flex-col items-center justify-center gap-0.5 text-[11.5px] font-medium rounded-xl transition-colors cursor-pointer ${
                activeTab === 'protocol'
                  ? 'text-[#0F766E] bg-teal-50/70 font-semibold'
                  : 'text-slate-600'
              }`}
            >
              <ClipboardList className="w-[18px] h-[18px]" aria-hidden="true" />
              <span className="whitespace-nowrap">Tra phác đồ</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('admin')}
              className={`min-h-[48px] h-14 flex flex-col items-center justify-center gap-0.5 text-[11.5px] font-medium rounded-xl transition-colors cursor-pointer ${
                activeTab === 'admin'
                  ? 'text-[#0F766E] bg-teal-50/70 font-semibold'
                  : 'text-slate-600'
              }`}
            >
              <ShieldCheck className="w-[18px] h-[18px]" aria-hidden="true" />
              <span className="whitespace-nowrap">Quản trị tài liệu</span>
            </button>
          </div>
        </nav>
      </div>
    </ErrorBoundary>
  );
}
