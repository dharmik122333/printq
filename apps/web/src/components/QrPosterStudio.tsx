import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
} from 'lucide-react';
import type { ShopDTO } from '@printq/shared';
import { apiFetch, apiFetchBlob } from '../lib/api';

interface QrDataResponse {
  shop: ShopDTO;
  uploadUrl: string;
  qrByIdUrl: string;
  svg: string;
  pngDataUrl: string;
}

export default function QrPosterStudio({
  onShopUpdated,
}: {
  onShopUpdated?: (shop: ShopDTO) => void;
}) {
  const [qrData, setQrData] = useState<QrDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const loadQr = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<QrDataResponse>('/api/shop/qr');
      setQrData(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQr();
  }, [loadQr]);

  const handleCopy = async () => {
    if (!qrData) return;
    await navigator.clipboard.writeText(qrData.uploadUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = async (format: 'png' | 'svg') => {
    const { blob } = await apiFetchBlob(`/api/shop/qr/download?format=${format}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `printq-${qrData?.shop.shopSlug || 'shop'}-qr.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRegenerate = async () => {
    if (!confirm('Regenerate QR identifier? Printed posters using the short /s/ code will need updating.')) {
      return;
    }
    setRegenerating(true);
    try {
      const res = await apiFetch<{ shop: ShopDTO }>('/api/shop/qr/regenerate', { method: 'POST' });
      onShopUpdated?.(res.shop);
      await loadQr();
    } finally {
      setRegenerating(false);
    }
  };

  const handlePrintPoster = () => {
    window.print();
  };

  if (loading || !qrData) {
    return (
      <div className="bg-white ink-border p-8 font-mono-code text-sm">
        Generating shop QR matrix...
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Controls Column */}
      <div className="xl:col-span-5 space-y-4 no-print">
        <div className="bg-white ink-border ink-shadow p-6 space-y-4">
          <div className="flex items-center justify-between border-b-2 border-[#171717] pb-3">
            <h2 className="font-display font-bold text-xl">Shop QR Controls</h2>
            <span className="px-2 py-0.5 bg-[#A9E5C4] ink-border font-mono-code text-xs font-bold">
              ACTIVE
            </span>
          </div>

          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1.5">
              Customer Upload URL
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={qrData.uploadUrl}
                className="flex-1 px-3 py-2 bg-[#FFF5E6] ink-border font-mono-code text-xs"
              />
              <button
                onClick={handleCopy}
                className="ink-btn px-3 py-2 bg-[#FFD84D] font-bold text-xs flex items-center gap-1 cursor-pointer"
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <a
              href={qrData.uploadUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-bold text-[#2457FF] mt-2 hover:underline"
            >
              Open Customer Upload Page <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2">
            <button
              onClick={() => handleDownload('png')}
              className="ink-btn bg-[#FF5A1F] text-[#FFF5E6] py-2.5 px-3 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" /> Download PNG
            </button>
            <button
              onClick={() => handleDownload('svg')}
              className="ink-btn bg-[#2457FF] text-[#FFF5E6] py-2.5 px-3 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" /> Download SVG
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={handlePrintPoster}
              className="ink-btn bg-[#171717] text-[#FFF5E6] py-2.5 px-3 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print Counter Poster
            </button>
            <button
              onClick={handleRegenerate}
              disabled={regenerating}
              className="ink-btn bg-[#FFF5E6] text-[#171717] py-2.5 px-3 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${regenerating ? 'animate-spin' : ''}`} />
              Regenerate ID
            </button>
          </div>

          <p className="text-xs text-[#171717]/70 pt-2 border-t border-[#171717]/20">
            QR Identifier: <span className="font-mono-code font-bold">{qrData.shop.qrCodeIdentifier}</span>
          </p>
        </div>
      </div>

      {/* Printable Editorial QR Counter Poster */}
      <div className="xl:col-span-7">
        <div className="bg-[#FFF5E6] ink-border ink-shadow-lg p-6 sm:p-10 max-w-xl mx-auto print:shadow-none print:max-w-full">
          <div className="border-b-4 border-[#171717] pb-4 mb-6 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 bg-[#FF5A1F] ink-border flex items-center justify-center font-display font-bold text-2xl text-[#FFF5E6]">
                Q
              </div>
              <div>
                <span className="font-mono-code text-[11px] uppercase tracking-widest block">
                  PRINTQ EXPRESS COUNTER
                </span>
                <h3 className="font-display font-bold text-2xl leading-none">
                  {qrData.shop.shopName}
                </h3>
              </div>
            </div>
            <span className="px-3 py-1 bg-[#FFD84D] ink-border font-mono-code text-xs font-bold">
              NO APP NEEDED
            </span>
          </div>

          <div className="bg-[#2457FF] text-[#FFF5E6] ink-border p-6 text-center mb-6">
            <p className="font-display font-bold text-2xl sm:text-3xl mb-1">
              Scan to Send Files for Printing
            </p>
            <p className="text-xs sm:text-sm text-[#FFD84D] font-mono-code uppercase">
              Photos • PDFs • Word • Excel • PowerPoint • ZIP
            </p>
          </div>

          <div className="bg-white ink-border p-6 flex flex-col items-center justify-center mb-6">
            <img
              src={qrData.pngDataUrl}
              alt={`QR Code for ${qrData.shop.shopName}`}
              className="w-64 h-64 sm:w-72 sm:h-72 object-contain"
            />
            <p className="mt-3 font-mono-code text-xs text-[#171717]/75 break-all text-center">
              {qrData.uploadUrl}
            </p>
          </div>

          <div className="grid grid-cols-4 gap-2 text-center text-xs font-display font-bold mb-5">
            <div className="p-2 bg-[#FFD84D] ink-border">01. SCAN</div>
            <div className="p-2 bg-white ink-border">02. UPLOAD</div>
            <div className="p-2 bg-[#A9E5C4] ink-border">03. PRINT</div>
            <div className="p-2 bg-[#FF5A1F] text-white ink-border">04. GONE</div>
          </div>

          <div className="bg-[#171717] text-[#FFF5E6] p-4 text-xs flex items-center justify-between gap-3">
            <span className="font-bold text-[#A9E5C4]">PRIVACY GUARANTEED</span>
            <span className="font-mono-code text-right">
              Encrypted temp upload • Auto-deleted in {qrData.shop.retentionMinutes}m or after print
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
