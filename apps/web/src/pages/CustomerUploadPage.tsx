import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CheckCircle2,
  Clock,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Lock,
  MapPin,
  Printer,
  ShieldCheck,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import {
  apiFetch,
  formatBytes,
  getWsBase,
  uploadOrderWithProgress,
} from '../lib/api';

interface PublicShopInfo {
  id: string;
  shopName: string;
  shopSlug: string;
  address: string | null;
  welcomeMessage: string | null;
  retentionMinutes: number;
  autoDeleteAfterPrint: boolean;
  maxFileSizeMb: number;
  maxOrderSizeMb: number;
  maxFilesPerOrder: number;
}

interface QueuedLocalFile {
  localId: string;
  file: File;
  previewUrl: string | null;
}

interface SubmittedReceipt {
  jobId: string;
  jobReference: string;
  accessToken: string;
  status: string;
  fileCount: number;
  totalSizeBytes: number;
  expiresAt: string;
  shopName: string;
  filesDeleted?: boolean;
}

const ACCEPTED_INPUT =
  '.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.csv,.txt,.zip,image/*,application/pdf';

export default function CustomerUploadPage() {
  const { identifier = '' } = useParams();
  const [shop, setShop] = useState<PublicShopInfo | null>(null);
  const [shopError, setShopError] = useState('');
  const [loadingShop, setLoadingShop] = useState(true);

  const [queued, setQueued] = useState<QueuedLocalFile[]>([]);
  const [customerNote, setCustomerNote] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadError, setUploadError] = useState('');
  const [receipt, setReceipt] = useState<SubmittedReceipt | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLoadingShop(true);
    apiFetch<{ shop: PublicShopInfo }>(`/api/shop/public/${encodeURIComponent(identifier)}`)
      .then((res) => {
        setShop(res.shop);
        setShopError('');
      })
      .catch((err) => {
        setShopError(err instanceof Error ? err.message : 'Shop not found');
      })
      .finally(() => setLoadingShop(false));
  }, [identifier]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      queued.forEach((q) => {
        if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      });
    };
  }, [queued]);

  // Live WebSocket updates for submitted job
  useEffect(() => {
    if (!receipt) return;
    const ws = new WebSocket(
      `${getWsBase()}/ws?role=customer&jobId=${encodeURIComponent(receipt.jobId)}&token=${encodeURIComponent(receipt.accessToken)}`
    );
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as {
          type: string;
          status?: string;
          filesDeleted?: boolean;
        };
        if (msg.type === 'job_status' || msg.type === 'job_files_purged') {
          setReceipt((prev) =>
            prev
              ? {
                  ...prev,
                  status: msg.status || prev.status,
                  filesDeleted: msg.filesDeleted ?? prev.filesDeleted,
                }
              : prev
          );
        }
      } catch {
        // ignore
      }
    };

    const poll = setInterval(() => {
      apiFetch<{ status: string; filesDeleted: boolean }>(
        `/api/public/jobs/${encodeURIComponent(receipt.jobId)}/status?token=${encodeURIComponent(receipt.accessToken)}`
      )
        .then((s) => {
          setReceipt((prev) =>
            prev ? { ...prev, status: s.status, filesDeleted: s.filesDeleted } : prev
          );
        })
        .catch(() => {});
    }, 8000);

    return () => {
      ws.close();
      clearInterval(poll);
    };
  }, [receipt?.jobId, receipt?.accessToken]);

  const addFiles = useCallback((fileList: FileList | File[]) => {
    setUploadError('');
    const incoming = Array.from(fileList);
    setQueued((prev) => {
      const next = [...prev];
      for (const file of incoming) {
        const isImg = file.type.startsWith('image/') && !file.type.includes('heic');
        next.push({
          localId: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
          file,
          previewUrl: isImg ? URL.createObjectURL(file) : null,
        });
      }
      return next;
    });
  }, []);

  const removeQueued = (localId: string) => {
    setQueued((prev) => {
      const target = prev.find((q) => q.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((q) => q.localId !== localId);
    });
  };

  const totalBytes = useMemo(
    () => queued.reduce((sum, item) => sum + item.file.size, 0),
    [queued]
  );

  const handleSubmit = async () => {
    if (!shop || queued.length === 0) return;
    setUploadError('');
    setUploading(true);
    setUploadPercent(0);
    try {
      const res = await uploadOrderWithProgress<SubmittedReceipt>(
        identifier,
        queued.map((q) => q.file),
        customerNote,
        setUploadPercent
      );
      setReceipt(res);
      setQueued([]);
      setCustomerNote('');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  if (loadingShop) {
    return (
      <div className="min-h-screen bg-[#FFF5E6] flex items-center justify-center p-6">
        <div className="ink-border bg-white px-6 py-5 ink-shadow flex items-center gap-3 font-display font-bold">
          <Loader2 className="w-5 h-5 animate-spin text-[#FF5A1F]" /> Loading printing shop...
        </div>
      </div>
    );
  }

  if (shopError || !shop) {
    return (
      <div className="min-h-screen bg-[#FFF5E6] flex items-center justify-center p-6">
        <div className="max-w-md w-full ink-border bg-white p-8 ink-shadow text-center">
          <XCircle className="w-12 h-12 text-[#F04438] mx-auto mb-3" />
          <h1 className="font-display font-bold text-2xl mb-2">Shop QR Not Found</h1>
          <p className="text-sm text-[#171717]/75">
            {shopError || 'This QR code may have been regenerated or the link is invalid.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF5E6] text-[#171717] pb-16">
      {/* Shop Header */}
      <header className="bg-[#171717] text-[#FFF5E6] border-b-2 border-[#171717] px-4 py-4">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#FF5A1F] text-[#FFF5E6] font-display font-bold text-xl flex items-center justify-center border-2 border-[#FFF5E6]">
              Q
            </div>
            <div>
              <h1 className="font-display font-bold text-lg sm:text-xl leading-tight">
                {shop.shopName}
              </h1>
              {shop.address && (
                <p className="text-xs text-[#FFF5E6]/70 flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> {shop.address}
                </p>
              )}
            </div>
          </div>
          <span className="px-2.5 py-1 bg-[#A9E5C4] text-[#171717] font-mono-code text-[11px] font-bold uppercase shrink-0">
            NO ACCOUNT NEEDED
          </span>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-6 space-y-5">
        {/* Privacy Promise Strip */}
        <div className="bg-[#A9E5C4] ink-border p-4 flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm">
            <p className="font-bold">Private & Temporary Upload</p>
            <p className="text-[#171717]/85">
              Files are encrypted in temporary storage and auto-deleted{' '}
              {shop.autoDeleteAfterPrint ? 'right after printing' : `after ${shop.retentionMinutes} minutes`}{' '}
              (max {shop.retentionMinutes} min retention).
            </p>
          </div>
        </div>

        {receipt ? (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white ink-border ink-shadow-lg p-6 sm:p-8 space-y-6"
          >
            <div className="flex items-center justify-between border-b-2 border-[#171717] pb-4">
              <div>
                <span className="text-xs font-mono-code uppercase text-[#171717]/60 block">
                  Show this reference at the counter
                </span>
                <span className="font-mono-code text-3xl sm:text-4xl font-bold text-[#FF5A1F]">
                  {receipt.jobReference}
                </span>
              </div>
              <CheckCircle2 className="w-10 h-10 text-[#2457FF]" />
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="p-3 bg-[#FFF5E6] ink-border">
                <span className="text-xs font-mono-code uppercase text-[#171717]/60 block">
                  Live Status
                </span>
                <span className="font-display font-bold text-base uppercase text-[#2457FF]">
                  {receipt.status.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="p-3 bg-[#FFF5E6] ink-border">
                <span className="text-xs font-mono-code uppercase text-[#171717]/60 block">
                  Files Submitted
                </span>
                <span className="font-display font-bold text-base">
                  {receipt.fileCount} ({formatBytes(receipt.totalSizeBytes)})
                </span>
              </div>
            </div>

            {/* Live Progress Steps */}
            <div className="space-y-2.5 text-sm">
              {[
                { key: 'ready_to_print', label: 'Encrypted & queued on shop screen', icon: Lock },
                { key: 'printing', label: 'Sending to shop printer', icon: Printer },
                { key: 'completed', label: 'Printed & temporary server files deleted', icon: CheckCircle2 },
              ].map((step) => {
                const active =
                  receipt.status === step.key ||
                  (step.key === 'ready_to_print' && ['printing', 'completed'].includes(receipt.status)) ||
                  (step.key === 'printing' && receipt.status === 'completed');
                return (
                  <div
                    key={step.key}
                    className={`flex items-center gap-3 p-3 border-2 ${
                      active ? 'border-[#171717] bg-[#FFD84D]/40 font-bold' : 'border-[#171717]/20 opacity-55'
                    }`}
                  >
                    <step.icon className="w-4 h-4 shrink-0" />
                    <span>{step.label}</span>
                  </div>
                );
              })}
            </div>

            {receipt.filesDeleted && (
              <div className="p-3 bg-[#A9E5C4] ink-border text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                Temporary encrypted files for {receipt.jobReference} have been purged from PrintQ storage.
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t-2 border-[#171717]/15 text-xs text-[#171717]/70">
              <span className="flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> Auto-expires:{' '}
                {new Date(receipt.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
              <button
                onClick={() => setReceipt(null)}
                className="font-bold text-[#2457FF] underline cursor-pointer"
              >
                Send Another Batch
              </button>
            </div>
          </motion.div>
        ) : (
          <>
            {shop.welcomeMessage && (
              <p className="text-sm sm:text-base font-medium bg-white ink-border p-4">
                {shop.welcomeMessage}
              </p>
            )}

            {/* Giant Mobile-First Drop & Tap Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`ink-border ink-shadow-lg p-8 sm:p-10 text-center cursor-pointer transition-colors ${
                dragOver ? 'bg-[#FFD84D]' : 'bg-white hover:bg-[#FFFDF9]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPTED_INPUT}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <div className="w-16 h-16 bg-[#FF5A1F] text-[#FFF5E6] ink-border mx-auto mb-4 flex items-center justify-center">
                <UploadCloud className="w-8 h-8" />
              </div>
              <h2 className="font-display font-bold text-xl sm:text-2xl mb-1.5">
                Tap to select photos & documents
              </h2>
              <p className="text-xs sm:text-sm text-[#171717]/75 mb-4">
                Or drag & drop multiple files here. Supports JPG, PNG, WEBP, HEIC, PDF, Word,
                PowerPoint, Excel, CSV, TXT & ZIP.
              </p>
              <span className="inline-block px-4 py-2 bg-[#2457FF] text-[#FFF5E6] ink-border font-display font-bold text-sm">
                Browse Device Files
              </span>
              <p className="mt-3 text-[11px] font-mono-code text-[#171717]/60">
                Max {shop.maxFilesPerOrder} files • {shop.maxFileSizeMb} MB/file • {shop.maxOrderSizeMb} MB total
              </p>
            </div>

            {uploadError && (
              <div className="p-4 bg-[#F04438] text-white ink-border font-medium text-sm">
                {uploadError}
              </div>
            )}

            {/* Selected Files Preview Grid */}
            <AnimatePresence>
              {queued.length > 0 && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="bg-white ink-border ink-shadow p-4 sm:p-5 space-y-4"
                >
                  <div className="flex items-center justify-between border-b-2 border-[#171717] pb-3">
                    <span className="font-display font-bold text-base">
                      Selected Files ({queued.length}/{shop.maxFilesPerOrder})
                    </span>
                    <span className="font-mono-code text-xs font-bold px-2 py-1 bg-[#FFD84D] ink-border">
                      {formatBytes(totalBytes)} / {shop.maxOrderSizeMb} MB
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {queued.map((item) => (
                      <div
                        key={item.localId}
                        className="flex items-center gap-3 p-2.5 bg-[#FFF5E6] ink-border"
                      >
                        {item.previewUrl ? (
                          <img
                            src={item.previewUrl}
                            alt={item.file.name}
                            className="w-12 h-12 object-cover ink-border shrink-0"
                          />
                        ) : (
                          <div className="w-12 h-12 bg-[#FFD84D] ink-border flex items-center justify-center shrink-0">
                            <FileIcon name={item.file.name} />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold truncate">{item.file.name}</p>
                          <p className="text-xs font-mono-code text-[#171717]/65">
                            {formatBytes(item.file.size)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeQueued(item.localId);
                          }}
                          className="p-2 text-[#F04438] hover:bg-[#F04438]/10 cursor-pointer"
                          aria-label={`Remove ${item.file.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div>
                    <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                      Optional Instructions for Shop Owner
                    </label>
                    <input
                      type="text"
                      maxLength={240}
                      value={customerNote}
                      onChange={(e) => setCustomerNote(e.target.value)}
                      placeholder="e.g. Spiral binding, 2 passport sheets, B&W double-sided"
                      className="w-full px-3 py-2 bg-[#FFF5E6] ink-border text-sm"
                    />
                  </div>

                  {uploading && (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs font-mono-code font-bold">
                        <span>ENCRYPTING & UPLOADING...</span>
                        <span>{uploadPercent}%</span>
                      </div>
                      <div className="w-full h-3 bg-[#FFF5E6] ink-border overflow-hidden">
                        <div
                          className="h-full bg-[#2457FF] transition-all duration-150"
                          style={{ width: `${uploadPercent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={uploading}
                    onClick={handleSubmit}
                    className="w-full ink-btn bg-[#FF5A1F] text-[#FFF5E6] py-3.5 font-display font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {uploading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" /> Sending Print Request...
                      </>
                    ) : (
                      <>
                        <Printer className="w-5 h-5" /> Submit {queued.length} File
                        {queued.length > 1 ? 's' : ''} to Print
                      </>
                    )}
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        )}
      </main>
    </div>
  );
}

function FileIcon({ name }: { name: string }) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.zip')) return <FileArchive className="w-5 h-5" />;
  if (lower.endsWith('.xls') || lower.endsWith('.xlsx') || lower.endsWith('.csv'))
    return <FileSpreadsheet className="w-5 h-5" />;
  if (lower.match(/\.(jpg|jpeg|png|webp|heic|heif)$/)) return <ImageIcon className="w-5 h-5" />;
  return <FileText className="w-5 h-5" />;
}
