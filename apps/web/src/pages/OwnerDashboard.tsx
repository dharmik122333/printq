import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Flame,
  History,
  Image as ImageIcon,
  Inbox,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Store,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { PrintJobDTO, PrinterDTO, ShopDTO, TemporaryFileDTO } from '@printq/shared';
import { useAuth } from '../context/AuthContext';
import { apiFetch, apiFetchBlob, formatBytes, getStoredToken, getWsBase } from '../lib/api';
import QrPosterStudio from '../components/QrPosterStudio';
import FilePreviewModal from '../components/FilePreviewModal';
import PasswordInput from '../components/PasswordInput';

type NavTab =
  | 'overview'
  | 'incoming'
  | 'all_jobs'
  | 'qr'
  | 'printers'
  | 'profile'
  | 'privacy'
  | 'account';

interface JobsResponse {
  stats: { totalToday: number; pending: number; completed: number; failed: number };
  jobs: PrintJobDTO[];
}

interface AuditEntry {
  id: string;
  actor_type: string;
  action: string;
  job_reference: string | null;
  metadata_json: Record<string, unknown>;
  created_at: string;
}

export default function OwnerDashboard() {
  const { user, shop, logout, setShop, setUser } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<NavTab>('incoming');
  const [jobsData, setJobsData] = useState<JobsResponse>({
    stats: { totalToday: 0, pending: 0, completed: 0, failed: 0 },
    jobs: [],
  });
  const [printers, setPrinters] = useState<PrinterDTO[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');

  // Preview modal & Printing state
  const [previewFile, setPreviewFile] = useState<TemporaryFileDTO | null>(null);
  const [printingJobId, setPrintingJobId] = useState<string | null>(null);
  const [pendingConfirmJob, setPendingConfirmJob] = useState<{
    jobId: string;
    jobReference: string;
    warnings: string[];
  } | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const printFrameRef = useRef<HTMLIFrameElement>(null);

  const fetchJobs = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        status: statusFilter,
        search,
        sort: sortOrder,
      });
      const res = await apiFetch<JobsResponse>(`/api/owner/jobs?${qs.toString()}`);
      setJobsData(res);
    } finally {
      setLoadingJobs(false);
    }
  }, [statusFilter, search, sortOrder]);

  const fetchPrinters = useCallback(async () => {
    const res = await apiFetch<{ printers: PrinterDTO[] }>('/api/shop/printers');
    setPrinters(res.printers);
  }, []);

  const fetchAudit = useCallback(async () => {
    const res = await apiFetch<{ logs: AuditEntry[] }>('/api/shop/audit');
    setAuditLogs(res.logs);
  }, []);

  useEffect(() => {
    fetchJobs();
    fetchPrinters();
  }, [fetchJobs, fetchPrinters]);

  useEffect(() => {
    if (tab === 'privacy') fetchAudit();
  }, [tab, fetchAudit]);

  // Real-time WebSocket listener for incoming orders & local agent status
  useEffect(() => {
    if (!shop) return;
    const token = getStoredToken();
    const wsUrl = `${getWsBase()}/ws?role=owner${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as { type: string; jobReference?: string };
        if (
          ['job_created', 'job_updated', 'job_files_purged', 'agent_job_status'].includes(msg.type)
        ) {
          fetchJobs();
          if (msg.type === 'job_created' && msg.jobReference) {
            setBannerMsg({
              kind: 'ok',
              text: `New print order received: ${msg.jobReference}`,
            });
          }
        }
        if (msg.type === 'printer_status') {
          fetchPrinters();
        }
      } catch {
        // ignore
      }
    };

    return () => ws.close();
  }, [shop?.id, fetchJobs, fetchPrinters]);

  const handleBrowserPrint = async (job: PrintJobDTO, fileIds?: string[]) => {
    setPrintingJobId(job.id);
    setBannerMsg(null);
    try {
      const { blob, headers } = await apiFetchBlob(`/api/owner/jobs/${job.id}/print-bundle`, {
        method: 'POST',
        body: JSON.stringify({ fileIds }),
      });

      const warnHeader = headers.get('X-Print-Warnings');
      const warnings = warnHeader ? (JSON.parse(warnHeader) as string[]) : [];

      const blobUrl = URL.createObjectURL(blob);
      const frame = printFrameRef.current;
      if (frame) {
        frame.onload = () => {
          setTimeout(() => {
            try {
              frame.contentWindow?.focus();
              frame.contentWindow?.print();
            } catch {
              window.open(blobUrl, '_blank');
            }
          }, 250);
        };
        frame.src = blobUrl;
      } else {
        window.open(blobUrl, '_blank');
      }

      setPendingConfirmJob({
        jobId: job.id,
        jobReference: job.jobReference,
        warnings,
      });
      await fetchJobs();
    } catch (err) {
      setBannerMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to prepare print bundle',
      });
    } finally {
      setPrintingJobId(null);
    }
  };

  const handleAgentDispatch = async (job: PrintJobDTO, printerId: string) => {
    setPrintingJobId(job.id);
    setBannerMsg(null);
    try {
      await apiFetch(`/api/owner/jobs/${job.id}/dispatch-agent`, {
        method: 'POST',
        body: JSON.stringify({ printerId }),
      });
      setBannerMsg({
        kind: 'ok',
        text: `Dispatched ${job.jobReference} to Local Print Agent.`,
      });
      await fetchJobs();
    } catch (err) {
      setBannerMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Agent dispatch failed',
      });
    } finally {
      setPrintingJobId(null);
    }
  };

  const handleUpdateJobStatus = async (
    jobId: string,
    status: 'completed' | 'failed' | 'ready_to_print'
  ) => {
    const res = await apiFetch<{ ok: boolean; filesDeleted: boolean }>(
      `/api/owner/jobs/${jobId}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status }),
      }
    );
    if (pendingConfirmJob?.jobId === jobId) {
      setPendingConfirmJob(null);
    }
    setBannerMsg({
      kind: 'ok',
      text: res.filesDeleted
        ? 'Order marked completed & all temporary customer files wiped from storage.'
        : `Order updated to ${status}.`,
    });
    await fetchJobs();
  };

  const handleManualPurge = async (jobId: string) => {
    await apiFetch(`/api/owner/jobs/${jobId}/purge`, { method: 'POST' });
    setBannerMsg({ kind: 'ok', text: 'Temporary files securely purged.' });
    await fetchJobs();
  };

  const onlineAgent = useMemo(
    () => printers.find((p) => p.connectionType === 'local_agent' && p.connectionStatus === 'online'),
    [printers]
  );

  const incomingQueue = useMemo(
    () =>
      jobsData.jobs.filter((j) =>
        ['uploading', 'submitted', 'processing', 'ready_to_print', 'printing'].includes(j.status)
      ),
    [jobsData.jobs]
  );

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'incoming', label: 'Incoming Orders', icon: Inbox, badge: incomingQueue.length },
    { id: 'all_jobs', label: 'All Print Jobs', icon: History },
    { id: 'qr', label: 'QR Code & Poster', icon: QrCode },
    { id: 'printers', label: 'Printer Settings', icon: Printer },
    { id: 'profile', label: 'Shop Profile', icon: Store },
    { id: 'privacy', label: 'Privacy Settings', icon: Shield },
    { id: 'account', label: 'Account Settings', icon: Settings },
  ];

  if (!shop || !user) return null;

  return (
    <div className="min-h-screen bg-[#FFF5E6] text-[#171717] flex flex-col lg:flex-row">
      {/* Hidden iframe for seamless Mode A Browser Printing */}
      <iframe ref={printFrameRef} title="PrintQ Print Frame" className="hidden" />

      {/* Sidebar */}
      <aside className="lg:w-72 bg-[#171717] text-[#FFF5E6] border-b-2 lg:border-b-0 lg:border-r-2 border-[#171717] flex flex-col justify-between shrink-0 no-print">
        <div>
          <div className="p-5 border-b border-[#FFF5E6]/20 flex items-center justify-between">
            <Link to="/" className="flex items-center gap-3">
              <div className="w-9 h-9 bg-[#FF5A1F] text-[#FFF5E6] font-display font-bold text-lg flex items-center justify-center border border-[#FFF5E6]">
                Q
              </div>
              <div>
                <span className="font-display font-bold text-lg block leading-none">PRINTQ</span>
                <span className="text-[10px] font-mono-code text-[#FFD84D] uppercase">
                  {shop.shopName}
                </span>
              </div>
            </Link>
            <span
              title={wsConnected ? 'Real-time connected' : 'Reconnecting'}
              className={`w-2.5 h-2.5 rounded-full ${wsConnected ? 'bg-[#A9E5C4]' : 'bg-[#F04438]'}`}
            />
          </div>

          <nav className="p-3 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-1 gap-1.5">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex items-center justify-between px-3 py-2.5 text-left text-sm font-display font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#FF5A1F] text-[#FFF5E6]'
                      : 'text-[#FFF5E6]/80 hover:bg-[#FFF5E6]/10'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <item.icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="px-1.5 py-0.5 bg-[#FFD84D] text-[#171717] font-mono-code text-[11px]">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-[#FFF5E6]/20 space-y-3">
          <div className="text-xs font-mono-code text-[#FFF5E6]/70">
            <p className="truncate font-bold text-[#FFF5E6]">{user.name}</p>
            <p className="truncate">{user.email}</p>
          </div>
          <button
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="w-full py-2 px-3 border border-[#FFF5E6]/30 text-xs font-bold flex items-center justify-center gap-2 hover:bg-[#F04438] hover:border-[#F04438] cursor-pointer transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-4 sm:p-8 overflow-y-auto">
        {/* Top Action & Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b-2 border-[#171717] no-print">
          <div>
            <span className="font-mono-code text-xs uppercase text-[#171717]/60 block">
              {wsConnected ? '● LIVE REAL-TIME QUEUE' : '○ POLLING MODE'}
            </span>
            <h1 className="font-display font-bold text-2xl sm:text-3xl capitalize">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => fetchJobs()}
              className="ink-btn bg-white px-3 py-2 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
            <button
              onClick={() => setTab('qr')}
              className="ink-btn bg-[#FFD84D] px-3.5 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <QrCode className="w-4 h-4" /> Shop QR Poster
            </button>
          </div>
        </div>

        {/* Notifications */}
        {bannerMsg && (
          <div
            className={`mb-5 p-3.5 ink-border flex items-center justify-between text-sm font-bold no-print ${
              bannerMsg.kind === 'ok' ? 'bg-[#A9E5C4]' : 'bg-[#F04438] text-white'
            }`}
          >
            <span>{bannerMsg.text}</span>
            <button onClick={() => setBannerMsg(null)} className="underline text-xs cursor-pointer">
              Dismiss
            </button>
          </div>
        )}

        {pendingConfirmJob && (
          <div className="mb-6 bg-[#FFD84D] ink-border ink-shadow p-4 flex flex-wrap items-center justify-between gap-4 no-print">
            <div>
              <p className="font-display font-bold text-base">
                Browser Print triggered for {pendingConfirmJob.jobReference}
              </p>
              <p className="text-xs text-[#171717]/80">
                Once your printer finishes, confirm completion to immediately purge encrypted customer files.
              </p>
              {pendingConfirmJob.warnings.map((w, i) => (
                <p key={i} className="text-xs font-bold text-[#F04438] mt-1">
                  Note: {w}
                </p>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => handleUpdateJobStatus(pendingConfirmJob.jobId, 'completed')}
                className="ink-btn bg-[#171717] text-[#A9E5C4] px-4 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" /> Confirm Printed & Wipe Files
              </button>
              <button
                onClick={() => handleUpdateJobStatus(pendingConfirmJob.jobId, 'failed')}
                className="ink-btn bg-white text-[#F04438] px-3 py-2 text-xs font-bold cursor-pointer"
              >
                Report Error
              </button>
            </div>
          </div>
        )}

        {/* TAB: OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
              <StatTile label="Orders Today" value={jobsData.stats.totalToday} color="bg-[#FFD84D]" />
              <StatTile label="Pending Queue" value={jobsData.stats.pending} color="bg-[#FF5A1F] text-white" />
              <StatTile label="Completed" value={jobsData.stats.completed} color="bg-[#A9E5C4]" />
              <StatTile label="Failed Jobs" value={jobsData.stats.failed} color="bg-white" />
              <div className="bg-[#2457FF] text-[#FFF5E6] ink-border ink-shadow p-5 flex flex-col justify-between">
                <span className="font-mono-code text-[11px] uppercase opacity-80">
                  Printer Connection
                </span>
                <div className="mt-2">
                  <p className="font-display font-bold text-lg">
                    {onlineAgent ? 'Local Agent Online' : 'Browser Print Ready'}
                  </p>
                  <p className="text-xs opacity-80">
                    {onlineAgent ? onlineAgent.printerName : 'Mode A active'}
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-white ink-border ink-shadow p-6">
              <div className="flex items-center justify-between mb-4 border-b-2 border-[#171717] pb-3">
                <h2 className="font-display font-bold text-xl">Recent Print Orders</h2>
                <button
                  onClick={() => setTab('incoming')}
                  className="text-xs font-bold text-[#2457FF] underline cursor-pointer"
                >
                  Open Queue →
                </button>
              </div>
              {jobsData.jobs.length === 0 ? (
                <EmptyOrdersState onShowQr={() => setTab('qr')} />
              ) : (
                <div className="space-y-3">
                  {jobsData.jobs.slice(0, 5).map((job) => (
                    <JobCard
                      key={job.id}
                      job={job}
                      printing={printingJobId === job.id}
                      onlineAgent={onlineAgent}
                      onPreviewFile={setPreviewFile}
                      onBrowserPrint={handleBrowserPrint}
                      onAgentPrint={handleAgentDispatch}
                      onComplete={(id) => handleUpdateJobStatus(id, 'completed')}
                      onPurge={handleManualPurge}
                      onSaved={fetchJobs}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: INCOMING ORDERS & ALL PRINT JOBS */}
        {(tab === 'incoming' || tab === 'all_jobs') && (
          <div className="space-y-5">
            {/* Search / Filter Bar */}
            <div className="bg-white ink-border p-4 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#171717]/50" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search Job ID (e.g. PQ-8F3K2)..."
                  className="w-full pl-9 pr-3 py-2 bg-[#FFF5E6] ink-border text-sm font-mono-code"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 bg-[#FFF5E6] ink-border text-sm font-bold"
              >
                <option value="all">All Statuses</option>
                <option value="ready_to_print">Ready to Print</option>
                <option value="printing">Printing</option>
                <option value="completed">Completed</option>
                <option value="failed">Failed</option>
                <option value="expired">Expired</option>
              </select>
              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as 'newest' | 'oldest')}
                className="px-3 py-2 bg-[#FFF5E6] ink-border text-sm font-bold"
              >
                <option value="newest">Newest First</option>
                <option value="oldest">Oldest First</option>
              </select>
            </div>

            {loadingJobs ? (
              <div className="bg-white ink-border p-8 flex items-center gap-2 font-mono-code text-sm">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading print orders...
              </div>
            ) : (tab === 'incoming' ? incomingQueue : jobsData.jobs).length === 0 ? (
              <EmptyOrdersState onShowQr={() => setTab('qr')} />
            ) : (
              <div className="space-y-4">
                {(tab === 'incoming' ? incomingQueue : jobsData.jobs).map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    printing={printingJobId === job.id}
                    onlineAgent={onlineAgent}
                    onPreviewFile={setPreviewFile}
                    onBrowserPrint={handleBrowserPrint}
                    onAgentPrint={handleAgentDispatch}
                    onComplete={(id) => handleUpdateJobStatus(id, 'completed')}
                    onPurge={handleManualPurge}
                    onSaved={fetchJobs}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: QR CODE */}
        {tab === 'qr' && <QrPosterStudio onShopUpdated={setShop} />}

        {/* TAB: PRINTER SETTINGS */}
        {tab === 'printers' && (
          <PrinterSettingsPanel
            printers={printers}
            onRefresh={fetchPrinters}
          />
        )}

        {/* TAB: SHOP PROFILE */}
        {tab === 'profile' && <ShopProfilePanel shop={shop} onUpdated={setShop} />}

        {/* TAB: PRIVACY SETTINGS */}
        {tab === 'privacy' && (
          <PrivacySettingsPanel
            shop={shop}
            auditLogs={auditLogs}
            onUpdated={setShop}
            onRefreshAudit={fetchAudit}
          />
        )}

        {/* TAB: ACCOUNT SETTINGS */}
        {tab === 'account' && <AccountSettingsPanel user={user} onUpdated={setUser} />}
      </main>

      {/* File Preview & Image Studio Modal */}
      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          onClose={() => setPreviewFile(null)}
          onSaved={fetchJobs}
          onPrintSingle={(fileId) => {
            const job = jobsData.jobs.find((j) => j.id === previewFile.jobId);
            if (job) {
              setPreviewFile(null);
              handleBrowserPrint(job, [fileId]);
            }
          }}
        />
      )}
    </div>
  );
}

function StatTile({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className={`${color} ink-border ink-shadow p-5 flex flex-col justify-between`}>
      <span className="font-mono-code text-[11px] uppercase font-bold opacity-80">{label}</span>
      <span className="font-display font-bold text-4xl mt-2">{value}</span>
    </div>
  );
}

function EmptyOrdersState({ onShowQr }: { onShowQr: () => void }) {
  return (
    <div className="bg-white ink-border ink-shadow p-10 text-center max-w-xl mx-auto">
      <QrCode className="w-12 h-12 mx-auto mb-3 text-[#FF5A1F]" />
      <h3 className="font-display font-bold text-2xl mb-2">No Print Orders in This View</h3>
      <p className="text-sm text-[#171717]/75 mb-5">
        Put your shop QR poster on the counter. As soon as a customer scans and submits files, their
        order appears here automatically in real time.
      </p>
      <button
        onClick={onShowQr}
        className="ink-btn bg-[#2457FF] text-[#FFF5E6] px-5 py-2.5 font-display font-bold text-sm cursor-pointer"
      >
        View & Print Shop QR Poster
      </button>
    </div>
  );
}

function JobCard({
  job,
  printing,
  onlineAgent,
  onPreviewFile,
  onBrowserPrint,
  onAgentPrint,
  onComplete,
  onPurge,
  onSaved,
}: {
  job: PrintJobDTO;
  printing: boolean;
  onlineAgent?: PrinterDTO;
  onPreviewFile: (f: TemporaryFileDTO) => void;
  onBrowserPrint: (job: PrintJobDTO, fileIds?: string[]) => void;
  onAgentPrint: (job: PrintJobDTO, printerId: string) => void;
  onComplete: (jobId: string) => void;
  onPurge: (jobId: string) => void;
  onSaved: () => Promise<void> | void;
}) {
  const files = job.files || [];
  const activeFiles = files.filter((f) => !f.deletedAt);
  const hasActiveFiles = activeFiles.length > 0;
  const [editingOrder, setEditingOrder] = useState(false);
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [draftPageRanges, setDraftPageRanges] = useState<Record<string, string>>({});
  const [draftCopies, setDraftCopies] = useState<Record<string, number>>({});
  const [savingDrafts, setSavingDrafts] = useState(false);

  const openEditMode = () => {
    setSelectedFileIds(new Set(activeFiles.map((f) => f.id)));
    const ranges: Record<string, string> = {};
    const copies: Record<string, number> = {};
    for (const f of activeFiles) {
      ranges[f.id] = f.printSettings.pageRange || 'all';
      copies[f.id] = f.printSettings.copies || 1;
    }
    setDraftPageRanges(ranges);
    setDraftCopies(copies);
    setEditingOrder(true);
  };

  const toggleSelect = (id: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const activeSelected = activeFiles.filter((f) => selectedFileIds.has(f.id)).map((f) => f.id);

  const saveDraftSettings = async () => {
    setSavingDrafts(true);
    try {
      const updates: Promise<unknown>[] = [];
      for (const f of activeFiles) {
        const nextRange = (draftPageRanges[f.id] ?? f.printSettings.pageRange).trim() || 'all';
        const nextCopies = Math.max(1, Math.min(200, draftCopies[f.id] ?? f.printSettings.copies));
        if (
          nextRange !== f.printSettings.pageRange ||
          nextCopies !== f.printSettings.copies
        ) {
          updates.push(
            apiFetch(`/api/owner/files/${f.id}/settings`, {
              method: 'PATCH',
              body: JSON.stringify({ pageRange: nextRange, copies: nextCopies }),
            })
          );
        }
      }
      if (updates.length > 0) {
        await Promise.all(updates);
        await onSaved();
      }
    } finally {
      setSavingDrafts(false);
    }
  };

  const handlePrintSelected = async () => {
    if (activeSelected.length === 0) return;
    await saveDraftSettings();
    onBrowserPrint(job, activeSelected);
  };

  const badgeColor =
    job.status === 'completed'
      ? 'bg-[#A9E5C4]'
      : job.status === 'printing'
        ? 'bg-[#FFD84D]'
        : job.status === 'failed'
          ? 'bg-[#F04438] text-white'
          : job.status === 'expired'
            ? 'bg-[#171717]/15'
            : 'bg-[#2457FF] text-white';

  return (
    <div className="bg-white ink-border ink-shadow p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-[#171717]/15 pb-3">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="font-mono-code text-xl font-bold text-[#FF5A1F]">
              {job.jobReference}
            </span>
            <span className={`px-2.5 py-0.5 ink-border font-mono-code text-[11px] font-bold uppercase ${badgeColor}`}>
              {job.status.replace(/_/g, ' ')}
            </span>
            <span className="text-xs font-mono-code text-[#171717]/65">
              {job.fileCount} files • {formatBytes(job.totalSizeBytes)}
            </span>
          </div>
          <p className="text-xs text-[#171717]/65 mt-1 flex items-center gap-3">
            <span>Submitted {new Date(job.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3" /> Expires{' '}
              {new Date(job.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </p>
          {job.customerNote && (
            <p className="mt-2 text-xs font-bold bg-[#FFD84D]/50 px-2.5 py-1 inline-block border border-[#171717]">
              Customer note: “{job.customerNote}”
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasActiveFiles && (
            <>
              {!editingOrder ? (
                <button
                  onClick={openEditMode}
                  className="ink-btn bg-white text-[#171717] px-3 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" /> Edit
                </button>
              ) : (
                <>
                  <button
                    onClick={() =>
                      setSelectedFileIds(
                        activeSelected.length === activeFiles.length
                          ? new Set()
                          : new Set(activeFiles.map((f) => f.id))
                      )
                    }
                    className="px-2.5 py-2 border-2 border-[#171717] bg-[#FFF5E6] text-xs font-bold cursor-pointer"
                  >
                    {activeSelected.length === activeFiles.length ? 'Clear All' : 'Select All'}
                  </button>
                  <button
                    onClick={handlePrintSelected}
                    disabled={printing || savingDrafts || activeSelected.length === 0}
                    className="ink-btn bg-[#FFD84D] text-[#171717] px-3.5 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {savingDrafts ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Printer className="w-3.5 h-3.5" />
                    )}
                    Print Selected ({activeSelected.length})
                  </button>
                  <button
                    onClick={async () => {
                      await saveDraftSettings();
                      setEditingOrder(false);
                    }}
                    disabled={savingDrafts}
                    className="px-3 py-2 border-2 border-[#171717] bg-[#171717] text-[#FFF5E6] text-xs font-bold cursor-pointer"
                  >
                    Done
                  </button>
                </>
              )}
              <button
                onClick={() => onBrowserPrint(job)}
                disabled={printing}
                className="ink-btn bg-[#FF5A1F] text-[#FFF5E6] px-4 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {printing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                {job.status === 'failed' ? 'Retry Print' : 'Print Entire Order'}
              </button>
              {onlineAgent && (
                <button
                  onClick={() => onAgentPrint(job, onlineAgent.id)}
                  disabled={printing}
                  className="ink-btn bg-[#2457FF] text-[#FFF5E6] px-3.5 py-2 text-xs font-display font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Wifi className="w-3.5 h-3.5" /> Direct Agent Print
                </button>
              )}
              <button
                onClick={() => onComplete(job.id)}
                className="ink-btn bg-[#A9E5C4] text-[#171717] px-3 py-2 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Done & Wipe
              </button>
              <button
                onClick={() => onPurge(job.id)}
                className="px-2.5 py-2 border-2 border-[#171717] text-[#F04438] hover:bg-[#F04438] hover:text-white text-xs font-bold cursor-pointer"
                title="Purge temporary files immediately"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Individual Files inside Job */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
        {files.map((f) => {
          const isDeleted = Boolean(f.deletedAt);
          const isSelected = selectedFileIds.has(f.id);
          return (
            <div
              key={f.id}
              className={`p-3 border-2 border-[#171717] space-y-2 ${
                isDeleted
                  ? 'bg-[#171717]/5 opacity-60'
                  : editingOrder && !isSelected
                    ? 'bg-[#FFF5E6]/50 opacity-70'
                    : 'bg-[#FFF5E6]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {editingOrder && !isDeleted && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(f.id)}
                      aria-label={`Select ${f.originalFilename} for print`}
                      className="w-4 h-4 accent-[#FF5A1F] shrink-0 cursor-pointer"
                    />
                  )}
                  <KindIcon kind={f.detectedFileType} />
                  <div className="min-w-0">
                    <p className="text-xs font-bold truncate">{f.originalFilename}</p>
                    <p className="text-[11px] font-mono-code text-[#171717]/70 truncate">
                      {isDeleted
                        ? 'Files wiped'
                        : `${f.printSettings.paperSize} • ${f.printSettings.colourMode.toUpperCase()} • ×${f.printSettings.copies}${
                            f.printSettings.pageRange !== 'all' ? ` • p.${f.printSettings.pageRange}` : ''
                          }`}
                    </p>
                  </div>
                </div>
                {!isDeleted && (
                  <button
                    onClick={() => onPreviewFile(f)}
                    className="px-2.5 py-1.5 bg-white ink-border text-xs font-bold flex items-center gap-1 hover:bg-[#FFD84D] shrink-0 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> Preview / Edit
                  </button>
                )}
              </div>

              {editingOrder && !isDeleted && (
                <div className="pt-2 border-t border-[#171717]/20 flex flex-wrap items-center gap-2 text-[11px]">
                  {f.detectedFileType !== 'image' && (
                    <label className="flex items-center gap-1 font-mono-code font-bold flex-1 min-w-[140px]">
                      <span>Pages{f.pageCount ? ` (1-${f.pageCount})` : ''}:</span>
                      <input
                        type="text"
                        value={draftPageRanges[f.id] ?? f.printSettings.pageRange}
                        onChange={(e) =>
                          setDraftPageRanges((prev) => ({ ...prev, [f.id]: e.target.value }))
                        }
                        placeholder="all or 1-3, 5"
                        className="w-full px-1.5 py-1 bg-white border border-[#171717] font-mono-code text-[11px]"
                      />
                    </label>
                  )}
                  <label className="flex items-center gap-1 font-mono-code font-bold">
                    <span>Copies:</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={draftCopies[f.id] ?? f.printSettings.copies}
                      onChange={(e) =>
                        setDraftCopies((prev) => ({
                          ...prev,
                          [f.id]: Math.max(1, Number(e.target.value)),
                        }))
                      }
                      className="w-14 px-1.5 py-1 bg-white border border-[#171717] font-mono-code text-[11px]"
                    />
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function KindIcon({ kind }: { kind: string }) {
  if (kind === 'image') return <ImageIcon className="w-4 h-4 text-[#FF5A1F] shrink-0" />;
  if (kind === 'csv' || kind.includes('xls'))
    return <FileSpreadsheet className="w-4 h-4 text-[#2457FF] shrink-0" />;
  if (kind === 'pdf') return <FileText className="w-4 h-4 text-[#F04438] shrink-0" />;
  return <FileArchive className="w-4 h-4 text-[#171717] shrink-0" />;
}

function PrinterSettingsPanel({
  printers,
  onRefresh,
}: {
  printers: PrinterDTO[];
  onRefresh: () => void;
}) {
  const [name, setName] = useState('');
  const [newToken, setNewToken] = useState<{ printerId: string; agentToken: string } | null>(null);

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ printerId: string; agentToken: string }>('/api/shop/printers/pair', {
      method: 'POST',
      body: JSON.stringify({ printerName: name }),
    });
    setNewToken(res);
    setName('');
    onRefresh();
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 space-y-4">
        <div className="bg-white ink-border ink-shadow p-6">
          <h2 className="font-display font-bold text-xl mb-3">Connected Printing Modes</h2>
          <div className="space-y-3">
            {printers.map((p) => (
              <div
                key={p.id}
                className="p-4 bg-[#FFF5E6] ink-border flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3">
                  {p.connectionStatus === 'online' ? (
                    <Wifi className="w-5 h-5 text-[#2457FF]" />
                  ) : (
                    <WifiOff className="w-5 h-5 text-[#171717]/40" />
                  )}
                  <div>
                    <p className="font-display font-bold text-base">{p.printerName}</p>
                    <p className="text-xs font-mono-code uppercase text-[#171717]/65">
                      {p.connectionType === 'browser'
                        ? 'Mode A: Browser Print Engine (Always Available)'
                        : `Mode B: Local Print Agent • ${p.connectionStatus}`}
                    </p>
                  </div>
                </div>
                {p.connectionType === 'local_agent' && (
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/shop/printers/${p.id}`, { method: 'DELETE' });
                      onRefresh();
                    }}
                    className="p-2 text-[#F04438] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="lg:col-span-5 bg-white ink-border ink-shadow p-6 space-y-4">
        <h3 className="font-display font-bold text-xl">Pair Local Print Agent (Mode B)</h3>
        <p className="text-xs text-[#171717]/75 leading-relaxed">
          Browsers restrict silent direct printing. Pair the PrintQ Local Agent on your counter PC to
          dispatch one-click silent jobs directly to local OS printers without browser popups.
        </p>

        <form onSubmit={handlePair} className="space-y-3">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Counter LaserJet Pro"
            className="w-full px-3 py-2 bg-[#FFF5E6] ink-border text-sm"
          />
          <button
            type="submit"
            className="w-full ink-btn bg-[#2457FF] text-[#FFF5E6] py-2.5 font-display font-bold text-sm flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Generate Agent Pairing Key
          </button>
        </form>

        {newToken && (
          <div className="p-4 bg-[#171717] text-[#FFF5E6] text-xs font-mono-code space-y-2">
            <p className="text-[#FFD84D] font-bold">SAVE THIS TOKEN NOW (SHOWN ONCE):</p>
            <p className="break-all">PRINTQ_PRINTER_ID={newToken.printerId}</p>
            <p className="break-all">PRINTQ_AGENT_TOKEN={newToken.agentToken}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ShopProfilePanel({
  shop,
  onUpdated,
}: {
  shop: ShopDTO;
  onUpdated: (s: ShopDTO) => void;
}) {
  const [shopName, setShopName] = useState(shop.shopName);
  const [address, setAddress] = useState(shop.address || '');
  const [welcomeMessage, setWelcomeMessage] = useState(shop.welcomeMessage || '');
  const [saved, setSaved] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ shop: ShopDTO }>('/api/shop/profile', {
      method: 'PATCH',
      body: JSON.stringify({ shopName, address: address || null, welcomeMessage: welcomeMessage || null }),
    });
    onUpdated(res.shop);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  return (
    <form onSubmit={handleSave} className="max-w-xl bg-white ink-border ink-shadow p-6 space-y-4">
      <h2 className="font-display font-bold text-xl border-b-2 border-[#171717] pb-2">
        Public Shop Branding
      </h2>
      <div>
        <label className="block text-xs font-mono-code font-bold uppercase mb-1">Shop Name</label>
        <input
          type="text"
          required
          value={shopName}
          onChange={(e) => setShopName(e.target.value)}
          className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
        />
      </div>
      <div>
        <label className="block text-xs font-mono-code font-bold uppercase mb-1">Shop Address</label>
        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
        />
      </div>
      <div>
        <label className="block text-xs font-mono-code font-bold uppercase mb-1">
          Customer Welcome Message
        </label>
        <textarea
          rows={3}
          value={welcomeMessage}
          onChange={(e) => setWelcomeMessage(e.target.value)}
          className="w-full px-3 py-2 bg-[#FFF5E6] ink-border text-sm"
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          className="ink-btn bg-[#FF5A1F] text-[#FFF5E6] px-5 py-2.5 font-display font-bold text-sm cursor-pointer"
        >
          Save Profile
        </button>
        {saved && <span className="text-xs font-bold text-[#2457FF]">Profile updated!</span>}
      </div>
    </form>
  );
}

function PrivacySettingsPanel({
  shop,
  auditLogs,
  onUpdated,
  onRefreshAudit,
}: {
  shop: ShopDTO;
  auditLogs: AuditEntry[];
  onUpdated: (s: ShopDTO) => void;
  onRefreshAudit: () => void;
}) {
  const [retentionMinutes, setRetentionMinutes] = useState(shop.retentionMinutes);
  const [autoDelete, setAutoDelete] = useState(shop.autoDeleteAfterPrint);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(shop.maxFileSizeMb);
  const [maxOrderSizeMb, setMaxOrderSizeMb] = useState(shop.maxOrderSizeMb);
  const [maxFilesPerOrder, setMaxFilesPerOrder] = useState(shop.maxFilesPerOrder);
  const [statusMsg, setStatusMsg] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ shop: ShopDTO }>('/api/shop/privacy', {
      method: 'PATCH',
      body: JSON.stringify({
        retentionMinutes,
        autoDeleteAfterPrint: autoDelete,
        maxFileSizeMb,
        maxOrderSizeMb,
        maxFilesPerOrder,
      }),
    });
    onUpdated(res.shop);
    onRefreshAudit();
    setStatusMsg('Privacy policy updated.');
  };

  const handleSweep = async () => {
    const res = await apiFetch<{ expiredJobs: number; orphanBlobsRemoved: number }>(
      '/api/shop/privacy/purge-expired',
      { method: 'POST' }
    );
    onRefreshAudit();
    setStatusMsg(
      `Expiration sweep complete: ${res.expiredJobs} expired orders wiped, ${res.orphanBlobsRemoved} orphan blobs removed.`
    );
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      <div className="xl:col-span-6 space-y-5">
        <form onSubmit={handleSave} className="bg-white ink-border ink-shadow p-6 space-y-4">
          <h2 className="font-display font-bold text-xl border-b-2 border-[#171717] pb-2">
            Ephemeral Retention & Upload Limits
          </h2>

          <label className="flex items-center gap-3 p-3 bg-[#A9E5C4]/50 ink-border cursor-pointer">
            <input
              type="checkbox"
              checked={autoDelete}
              onChange={(e) => setAutoDelete(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm font-bold">
              Immediately overwrite & delete customer files upon job completion
            </span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                Auto-Expiry (Minutes)
              </label>
              <input
                type="number"
                min={5}
                max={1440}
                value={retentionMinutes}
                onChange={(e) => setRetentionMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
              />
            </div>
            <div>
              <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                Max Files / Order
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={maxFilesPerOrder}
                onChange={(e) => setMaxFilesPerOrder(Number(e.target.value))}
                className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
              />
            </div>
            <div>
              <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                Max File Size (MB)
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={maxFileSizeMb}
                onChange={(e) => setMaxFileSizeMb(Number(e.target.value))}
                className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
              />
            </div>
            <div>
              <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                Max Order Size (MB)
              </label>
              <input
                type="number"
                min={5}
                max={500}
                value={maxOrderSizeMb}
                onChange={(e) => setMaxOrderSizeMb(Number(e.target.value))}
                className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="submit"
              className="ink-btn bg-[#2457FF] text-[#FFF5E6] px-5 py-2.5 font-display font-bold text-sm cursor-pointer"
            >
              Save Privacy Rules
            </button>
            <button
              type="button"
              onClick={handleSweep}
              className="ink-btn bg-[#FF5A1F] text-[#FFF5E6] px-4 py-2.5 font-display font-bold text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <Flame className="w-4 h-4" /> Purge Expired Files Now
            </button>
          </div>
          {statusMsg && <p className="text-xs font-bold text-[#2457FF]">{statusMsg}</p>}
        </form>

        <div className="bg-[#171717] text-[#FFF5E6] ink-border p-5 space-y-2 text-xs leading-relaxed">
          <div className="flex items-center gap-2 text-[#FFD84D] font-bold uppercase font-mono-code">
            <AlertTriangle className="w-4 h-4" /> Honest Privacy Architecture Disclosure
          </div>
          <p>
            PrintQ encrypts every customer file with AES-256-GCM inside an isolated temporary vault,
            never writes files to your Downloads folder, and wipes server copies automatically on
            print completion or expiration.
          </p>
          <p className="text-[#FFF5E6]/75">
            Limitation: When a browser or operating system prints a document, the OS print spooler,
            browser PDF engine, or printer hardware memory may temporarily buffer rendered pages
            outside PrintQ&apos;s control.
          </p>
        </div>
      </div>

      <div className="xl:col-span-6 bg-white ink-border ink-shadow p-6">
        <h3 className="font-display font-bold text-xl border-b-2 border-[#171717] pb-2 mb-3">
          Privacy-Safe Operational Audit Log
        </h3>
        <p className="text-xs text-[#171717]/70 mb-4">
          Logs record operational events only — customer filenames and file contents are never logged.
        </p>
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {auditLogs.map((log) => (
            <div
              key={log.id}
              className="p-2.5 bg-[#FFF5E6] border border-[#171717]/25 flex items-center justify-between text-xs font-mono-code"
            >
              <div>
                <span className="font-bold text-[#2457FF]">{log.action}</span>
                {log.job_reference && <span className="ml-2">({log.job_reference})</span>}
              </div>
              <span className="text-[#171717]/60">
                {new Date(log.created_at).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AccountSettingsPanel({
  user,
  onUpdated,
}: {
  user: { id: string; name: string; email: string; phone: string };
  onUpdated: (u: { id: string; name: string; email: string; phone: string }) => void;
}) {
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ user: typeof user }>('/api/auth/account', {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          phone,
          ...(newPassword ? { currentPassword, newPassword } : {}),
        }),
      });
      onUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setMsg('Account updated.');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Update failed');
    }
  };

  return (
    <form onSubmit={handleSave} className="max-w-lg bg-white ink-border ink-shadow p-6 space-y-4">
      <h2 className="font-display font-bold text-xl border-b-2 border-[#171717] pb-2">
        Owner Credentials
      </h2>
      {err && <div className="p-2.5 bg-[#F04438] text-white text-xs font-bold">{err}</div>}
      {msg && <div className="p-2.5 bg-[#A9E5C4] text-xs font-bold">{msg}</div>}
      <div>
        <label className="block text-xs font-mono-code font-bold uppercase mb-1">Owner Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
        />
      </div>
      <div>
        <label className="block text-xs font-mono-code font-bold uppercase mb-1">Phone</label>
        <input
          type="text"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="w-full px-3 py-2 bg-[#FFF5E6] ink-border"
        />
      </div>
      <div className="pt-3 border-t border-[#171717]/20 space-y-3">
        <p className="text-xs font-mono-code font-bold uppercase">Change Password (Optional)</p>
        <PasswordInput
          placeholder="Current password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          className="px-3 py-2 bg-[#FFF5E6] ink-border text-sm"
        />
        <PasswordInput
          placeholder="New password (min 8 chars)"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          className="px-3 py-2 bg-[#FFF5E6] ink-border text-sm"
        />
      </div>
      <button
        type="submit"
        className="ink-btn bg-[#171717] text-[#FFF5E6] px-5 py-2.5 font-display font-bold text-sm cursor-pointer"
      >
        Save Account Changes
      </button>
    </form>
  );
}
