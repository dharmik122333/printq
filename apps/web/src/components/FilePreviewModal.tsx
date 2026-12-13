import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Crop,
  FlipHorizontal,
  FlipVertical,
  LayoutGrid,
  Loader2,
  Printer,
  RotateCcw,
  RotateCw,
  Save,
  ShieldAlert,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_IMAGE_EDITS,
  PAPER_DIMENSIONS_MM,
  PAPER_SIZES,
  PHOTO_LAYOUTS,
  type ImageEditState,
  type PrintSettingsDTO,
  type TemporaryFileDTO,
} from '@printq/shared';
import { apiFetch, apiFetchBlob, formatBytes } from '../lib/api';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface DocumentPreviewPayload {
  mode: 'text' | 'table' | 'html_safe' | 'pdf_converted' | 'unsupported';
  libreOfficeAvailable: boolean;
  textContent?: string;
  htmlContent?: string;
  tables?: Array<{ sheetName: string; rows: string[][] }>;
  notice: string | null;
}

export default function FilePreviewModal({
  file,
  onClose,
  onSaved,
  onPrintSingle,
}: {
  file: TemporaryFileDTO;
  onClose: () => void;
  onSaved: () => void;
  onPrintSingle: (fileId: string) => void;
}) {
  const [settings, setSettings] = useState<PrintSettingsDTO>(file.printSettings);
  const [edits, setEdits] = useState<ImageEditState>({
    ...DEFAULT_IMAGE_EDITS,
    ...file.edits,
  });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [error, setError] = useState('');

  // Image editor state
  const [imgObjectUrl, setImgObjectUrl] = useState<string | null>(null);
  const [imgElement, setImgElement] = useState<HTMLImageElement | null>(null);
  const [imgZoom, setImgZoom] = useState(1);
  const [cropMode, setCropMode] = useState(false);
  const [showLayoutPreview, setShowLayoutPreview] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // PDF viewer state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [currentPdfPage, setCurrentPdfPage] = useState(1);
  const [pdfZoom, setPdfZoom] = useState(1.15);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set());
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const [pdfThumbUrls, setPdfThumbUrls] = useState<Record<number, string>>({});

  // Document preview state
  const [docPreview, setDocPreview] = useState<DocumentPreviewPayload | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);

  const isImage = file.detectedFileType === 'image';
  const isPdf = file.detectedFileType === 'pdf';

  // Load preview securely via authenticated blob fetch (never exposes public URL)
  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setLoadingPreview(true);
    setError('');

    (async () => {
      try {
        if (isImage) {
          const { blob } = await apiFetchBlob(`/api/owner/files/${file.id}/preview`);
          if (!active) return;
          createdUrl = URL.createObjectURL(blob);
          setImgObjectUrl(createdUrl);
          const img = new Image();
          img.onload = () => {
            if (active) setImgElement(img);
          };
          img.src = createdUrl;
        } else if (isPdf) {
          const { blob } = await apiFetchBlob(`/api/owner/files/${file.id}/preview`);
          if (!active) return;
          const ab = await blob.arrayBuffer();
          const doc = await pdfjsLib.getDocument({ data: ab }).promise;
          if (!active) return;
          setPdfDoc(doc);
          setPdfPageCount(doc.numPages);
          setSelectedPages(parseRangeToSet(file.printSettings.pageRange, doc.numPages));

          // Render small thumbnails for sidebar (first 24 pages)
          const thumbs: Record<number, string> = {};
          const limit = Math.min(doc.numPages, 24);
          for (let p = 1; p <= limit; p++) {
            const page = await doc.getPage(p);
            const vp = page.getViewport({ scale: 0.25 });
            const c = document.createElement('canvas');
            c.width = vp.width;
            c.height = vp.height;
            const ctx = c.getContext('2d');
            if (ctx) {
              await page.render({ canvasContext: ctx, viewport: vp }).promise;
              thumbs[p] = c.toDataURL('image/png');
            }
          }
          if (active) setPdfThumbUrls(thumbs);
        } else {
          const res = await apiFetch<{ preview: DocumentPreviewPayload }>(
            `/api/owner/files/${file.id}/document-preview`
          );
          if (!active) return;
          setDocPreview(res.preview);
          if (res.preview.mode === 'pdf_converted') {
            const { blob } = await apiFetchBlob(`/api/owner/files/${file.id}/preview`);
            const ab = await blob.arrayBuffer();
            const doc = await pdfjsLib.getDocument({ data: ab }).promise;
            if (!active) return;
            setPdfDoc(doc);
            setPdfPageCount(doc.numPages);
            setSelectedPages(parseRangeToSet(file.printSettings.pageRange, doc.numPages));
          }
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Preview failed');
      } finally {
        if (active) setLoadingPreview(false);
      }
    })();

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [file.id, isImage, isPdf]);

  // Render live edited image on Canvas
  useEffect(() => {
    if (!isImage || !imgElement || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const crop = edits.crop || { x: 0, y: 0, width: 1, height: 1 };
    const sx = Math.round(crop.x * imgElement.width);
    const sy = Math.round(crop.y * imgElement.height);
    const sw = Math.max(1, Math.round(crop.width * imgElement.width));
    const sh = Math.max(1, Math.round(crop.height * imgElement.height));

    const rad = (edits.rotateDeg * Math.PI) / 180;
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));

    const maxPreview = 640;
    const baseScale = Math.min(maxPreview / sw, maxPreview / sh, 1);
    const dw = sw * baseScale;
    const dh = sh * baseScale;

    canvas.width = Math.max(1, Math.round(dw * absCos + dh * absSin));
    canvas.height = Math.max(1, Math.round(dw * absSin + dh * absCos));

    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const brightnessPct = 100 + (edits.brightness || 0);
    const contrastPct = 100 + (edits.contrast || 0);
    const satPct = edits.grayscale || settings.colourMode === 'bw' ? 0 : 100 + (edits.saturation || 0);
    ctx.filter = `brightness(${brightnessPct}%) contrast(${contrastPct}%) saturate(${satPct}%)`;

    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rad);
    ctx.scale(edits.flipX ? -1 : 1, edits.flipY ? -1 : 1);
    ctx.drawImage(imgElement, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }, [isImage, imgElement, edits, settings.colourMode]);

  // Render current PDF page
  useEffect(() => {
    if (!pdfDoc || !pdfCanvasRef.current) return;
    let cancelled = false;
    (async () => {
      const page = await pdfDoc.getPage(currentPdfPage);
      if (cancelled || !pdfCanvasRef.current) return;
      const vp = page.getViewport({
        scale: pdfZoom,
        rotation: ((edits.rotateDeg % 360) + 360) % 360,
      });
      const canvas = pdfCanvasRef.current;
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, currentPdfPage, pdfZoom, edits.rotateDeg]);

  const applyAspectCrop = (preset: string) => {
    if (!imgElement) return;
    if (preset === 'free') {
      setEdits((e) => ({ ...e, crop: null, aspectPreset: 'free' }));
      return;
    }
    const ratioMap: Record<string, number> = {
      '1:1': 1,
      '4:6': 4 / 6,
      '5:7': 5 / 7,
      passport: 35 / 45,
      a4: 210 / 297,
    };
    const targetRatio = ratioMap[preset] || 1;
    const imgRatio = imgElement.width / imgElement.height;
    let w = 1;
    let h = 1;
    if (imgRatio > targetRatio) {
      w = targetRatio / imgRatio;
      h = 1;
    } else {
      w = 1;
      h = imgRatio / targetRatio;
    }
    setEdits((e) => ({
      ...e,
      aspectPreset: preset,
      crop: { x: (1 - w) / 2, y: (1 - h) / 2, width: w, height: h },
    }));
  };

  const togglePdfPageSelection = (pageNum: number) => {
    const next = new Set(selectedPages);
    if (next.has(pageNum)) {
      if (next.size > 1) next.delete(pageNum);
    } else {
      next.add(pageNum);
    }
    setSelectedPages(next);
    setSettings((s) => ({ ...s, pageRange: formatSetToRange(next, pdfPageCount) }));
  };

  const selectAllPdfPages = () => {
    const all = new Set(Array.from({ length: pdfPageCount }, (_, i) => i + 1));
    setSelectedPages(all);
    setSettings((s) => ({ ...s, pageRange: 'all' }));
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveMsg('');
    setError('');
    try {
      await apiFetch(`/api/owner/files/${file.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          paperSize: settings.paperSize,
          customWidthMm: settings.customWidthMm,
          customHeightMm: settings.customHeightMm,
          colourMode: settings.colourMode,
          orientation: settings.orientation,
          duplex: settings.duplex,
          copies: settings.copies,
          pageRange: settings.pageRange,
          scaling: settings.scaling,
          customScalePercent: settings.customScalePercent,
          printQuality: settings.printQuality,
          photoLayout: settings.photoLayout,
        }),
      });
      await apiFetch(`/api/owner/files/${file.id}/edits`, {
        method: 'PATCH',
        body: JSON.stringify(edits),
      });
      setSaveMsg('Settings & edits saved');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#171717]/80 flex items-center justify-center p-2 sm:p-4">
      <div className="bg-[#FFF5E6] ink-border ink-shadow-lg w-full max-w-7xl h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="bg-[#171717] text-[#FFF5E6] px-4 sm:px-6 py-3 flex items-center justify-between gap-4 border-b-2 border-[#171717]">
          <div className="min-w-0">
            <span className="font-mono-code text-[11px] text-[#FFD84D] uppercase block">
              PRINTQ STUDIO PREVIEW // {file.detectedFileType.toUpperCase()} • {formatBytes(file.fileSize)}
            </span>
            <h2 className="font-display font-bold text-lg truncate">{file.originalFilename}</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 bg-[#FFF5E6] text-[#171717] ink-border hover:bg-[#FF5A1F] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body Split */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left/Center Preview & Editor Canvas */}
          <div className="lg:col-span-8 flex flex-col bg-[#E8DEC8] border-b-2 lg:border-b-0 lg:border-r-2 border-[#171717] overflow-hidden">
            {/* Toolbar */}
            <div className="bg-white border-b-2 border-[#171717] px-4 py-2.5 flex flex-wrap items-center gap-2">
              {isImage && (
                <>
                  <button
                    onClick={() => setEdits((e) => ({ ...e, rotateDeg: (e.rotateDeg - 90) % 360 }))}
                    className="px-2.5 py-1.5 bg-[#FFF5E6] ink-border text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> -90°
                  </button>
                  <button
                    onClick={() => setEdits((e) => ({ ...e, rotateDeg: (e.rotateDeg + 90) % 360 }))}
                    className="px-2.5 py-1.5 bg-[#FFF5E6] ink-border text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> +90°
                  </button>
                  <button
                    onClick={() => setEdits((e) => ({ ...e, flipX: !e.flipX }))}
                    className={`px-2.5 py-1.5 ink-border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                      edits.flipX ? 'bg-[#FFD84D]' : 'bg-[#FFF5E6]'
                    }`}
                  >
                    <FlipHorizontal className="w-3.5 h-3.5" /> Flip H
                  </button>
                  <button
                    onClick={() => setEdits((e) => ({ ...e, flipY: !e.flipY }))}
                    className={`px-2.5 py-1.5 ink-border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                      edits.flipY ? 'bg-[#FFD84D]' : 'bg-[#FFF5E6]'
                    }`}
                  >
                    <FlipVertical className="w-3.5 h-3.5" /> Flip V
                  </button>
                  <button
                    onClick={() => setCropMode((v) => !v)}
                    className={`px-2.5 py-1.5 ink-border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                      cropMode ? 'bg-[#2457FF] text-white' : 'bg-[#FFF5E6]'
                    }`}
                  >
                    <Crop className="w-3.5 h-3.5" /> Aspect Crop
                  </button>
                  <button
                    onClick={() => setShowLayoutPreview((v) => !v)}
                    className={`px-2.5 py-1.5 ink-border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                      showLayoutPreview ? 'bg-[#FF5A1F] text-white' : 'bg-[#FFF5E6]'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" /> Sheet Layout Preview
                  </button>
                  <button
                    onClick={() => setImgZoom((z) => Math.max(0.5, z - 0.15))}
                    className="p-1.5 bg-[#FFF5E6] ink-border cursor-pointer"
                    title="Zoom Out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setImgZoom((z) => Math.min(2, z + 0.15))}
                    className="p-1.5 bg-[#FFF5E6] ink-border cursor-pointer"
                    title="Zoom In"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setEdits({ ...DEFAULT_IMAGE_EDITS })}
                    className="ml-auto px-2.5 py-1.5 text-xs font-bold text-[#F04438] underline cursor-pointer"
                  >
                    Reset Edits
                  </button>
                </>
              )}

              {(isPdf || docPreview?.mode === 'pdf_converted') && pdfPageCount > 0 && (
                <>
                  <button
                    onClick={() => setCurrentPdfPage((p) => Math.max(1, p - 1))}
                    disabled={currentPdfPage <= 1}
                    className="p-1.5 bg-[#FFF5E6] ink-border disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-mono-code text-xs font-bold">
                    Page {currentPdfPage} / {pdfPageCount}
                  </span>
                  <button
                    onClick={() => setCurrentPdfPage((p) => Math.min(pdfPageCount, p + 1))}
                    disabled={currentPdfPage >= pdfPageCount}
                    className="p-1.5 bg-[#FFF5E6] ink-border disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setPdfZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}
                    className="p-1.5 bg-[#FFF5E6] ink-border cursor-pointer"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setPdfZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))}
                    className="p-1.5 bg-[#FFF5E6] ink-border cursor-pointer"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setEdits((e) => ({ ...e, rotateDeg: (e.rotateDeg + 90) % 360 }))}
                    className="px-2.5 py-1.5 bg-[#FFF5E6] ink-border text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Rotate
                  </button>
                  <button
                    onClick={selectAllPdfPages}
                    className="ml-auto px-3 py-1 bg-[#FFD84D] ink-border text-xs font-bold cursor-pointer"
                  >
                    Select All ({pdfPageCount})
                  </button>
                </>
              )}
            </div>

            {/* Crop & Tone Sub-bar for Images */}
            {isImage && (
              <div className="bg-[#FFF5E6] border-b-2 border-[#171717] px-4 py-2 flex flex-wrap items-center gap-4 text-xs">
                {cropMode && (
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-code font-bold uppercase">Crop Ratio:</span>
                    {['free', 'passport', '4:6', '5:7', '1:1', 'a4'].map((preset) => (
                      <button
                        key={preset}
                        onClick={() => applyAspectCrop(preset)}
                        className={`px-2 py-0.5 border border-[#171717] font-bold uppercase cursor-pointer ${
                          edits.aspectPreset === preset ? 'bg-[#FF5A1F] text-white' : 'bg-white'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2 font-bold">
                  Brightness ({edits.brightness})
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    value={edits.brightness}
                    onChange={(e) => setEdits((ed) => ({ ...ed, brightness: Number(e.target.value) }))}
                  />
                </label>
                <label className="flex items-center gap-2 font-bold">
                  Contrast ({edits.contrast})
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    value={edits.contrast}
                    onChange={(e) => setEdits((ed) => ({ ...ed, contrast: Number(e.target.value) }))}
                  />
                </label>
                <label className="flex items-center gap-2 font-bold">
                  Saturation ({edits.saturation})
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    value={edits.saturation}
                    onChange={(e) => setEdits((ed) => ({ ...ed, saturation: Number(e.target.value) }))}
                  />
                </label>
                <label className="flex items-center gap-1.5 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edits.grayscale}
                    onChange={(e) => setEdits((ed) => ({ ...ed, grayscale: e.target.checked }))}
                  />
                  Grayscale
                </label>
                <div className="flex items-center gap-1.5 font-bold">
                  <span className="font-mono-code uppercase">Resize (px):</span>
                  <input
                    type="number"
                    min={16}
                    max={12000}
                    placeholder="Auto W"
                    value={edits.targetWidthPx ?? ''}
                    onChange={(e) =>
                      setEdits((ed) => ({
                        ...ed,
                        targetWidthPx: e.target.value ? Number(e.target.value) : null,
                      }))
                    }
                    className="w-20 px-1.5 py-0.5 bg-white border border-[#171717] font-mono-code"
                  />
                  <span>×</span>
                  <input
                    type="number"
                    min={16}
                    max={12000}
                    placeholder="Auto H"
                    value={edits.targetHeightPx ?? ''}
                    onChange={(e) =>
                      setEdits((ed) => ({
                        ...ed,
                        targetHeightPx: e.target.value ? Number(e.target.value) : null,
                      }))
                    }
                    className="w-20 px-1.5 py-0.5 bg-white border border-[#171717] font-mono-code"
                  />
                </div>
              </div>
            )}

            {/* Preview Viewport */}
            <div className="flex-1 overflow-auto flex">
              {loadingPreview ? (
                <div className="m-auto flex items-center gap-2 font-display font-bold bg-white ink-border px-5 py-3">
                  <Loader2 className="w-5 h-5 animate-spin text-[#FF5A1F]" /> Decrypting temporary file...
                </div>
              ) : error ? (
                <div className="m-auto max-w-md bg-[#F04438] text-white ink-border p-5 font-medium text-sm">
                  {error}
                </div>
              ) : isImage ? (
                <div className="m-auto p-6 flex flex-col items-center gap-3">
                  {showLayoutPreview ? (
                    <PrintSheetPreview settings={settings} imgObjectUrl={imgObjectUrl} edits={edits} />
                  ) : (
                    <div
                      style={{ transform: `scale(${imgZoom})`, transformOrigin: 'center' }}
                      className="bg-white p-2 ink-border ink-shadow transition-transform"
                    >
                      <canvas ref={canvasRef} className="max-w-full max-h-[55vh] block" />
                    </div>
                  )}
                  <p className="text-xs font-mono-code bg-white ink-border px-3 py-1">
                    Print Layout: {settings.photoLayout.replace('_', ' ').toUpperCase()} • Paper:{' '}
                    {settings.paperSize} ({settings.orientation})
                  </p>
                </div>
              ) : pdfDoc ? (
                <div className="flex flex-1 overflow-hidden">
                  {/* PDF Thumbnails Strip */}
                  <div className="w-36 sm:w-44 bg-[#FFF5E6] border-r-2 border-[#171717] overflow-y-auto p-2.5 space-y-2.5 shrink-0">
                    {Array.from({ length: pdfPageCount }, (_, i) => i + 1).map((pageNum) => {
                      const isSel = selectedPages.has(pageNum);
                      return (
                        <div
                          key={pageNum}
                          className={`p-1.5 border-2 transition-colors ${
                            currentPdfPage === pageNum
                              ? 'border-[#FF5A1F] bg-[#FFD84D]/30'
                              : 'border-[#171717]/30 bg-white'
                          }`}
                        >
                          <button
                            onClick={() => setCurrentPdfPage(pageNum)}
                            className="w-full block cursor-pointer"
                          >
                            {pdfThumbUrls[pageNum] ? (
                              <img
                                src={pdfThumbUrls[pageNum]}
                                alt={`Page ${pageNum}`}
                                className="w-full border border-[#171717]/20"
                              />
                            ) : (
                              <div className="h-24 bg-[#FFF5E6] flex items-center justify-center text-xs font-mono-code">
                                P.{pageNum}
                              </div>
                            )}
                          </button>
                          <div className="flex items-center justify-between mt-1.5 text-[11px] font-mono-code font-bold">
                            <span>#{pageNum}</span>
                            <button
                              onClick={() => togglePdfPageSelection(pageNum)}
                              className="flex items-center gap-1 text-[#2457FF] cursor-pointer"
                              title="Toggle page for printing"
                            >
                              {isSel ? (
                                <CheckSquare className="w-3.5 h-3.5" />
                              ) : (
                                <Square className="w-3.5 h-3.5" />
                              )}
                              Print
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Full Page Canvas */}
                  <div className="flex-1 overflow-auto p-6 flex items-start justify-center">
                    <div className="bg-white ink-border ink-shadow">
                      <canvas ref={pdfCanvasRef} className="block" />
                    </div>
                  </div>
                </div>
              ) : docPreview ? (
                <div className="w-full p-6 overflow-auto space-y-4">
                  {docPreview.notice && (
                    <div className="p-3 bg-[#FFD84D] ink-border text-xs font-medium flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{docPreview.notice}</span>
                    </div>
                  )}
                  {docPreview.mode === 'text' && (
                    <pre className="bg-white ink-border p-5 font-mono-code text-xs whitespace-pre-wrap leading-relaxed">
                      {docPreview.textContent}
                    </pre>
                  )}
                  {docPreview.mode === 'html_safe' && (
                    <div
                      className="bg-white ink-border p-6 prose prose-sm max-w-none"
                      dangerouslySetInnerHTML={{ __html: docPreview.htmlContent || '' }}
                    />
                  )}
                  {docPreview.mode === 'table' &&
                    docPreview.tables?.map((t) => (
                      <div key={t.sheetName} className="bg-white ink-border overflow-x-auto">
                        <div className="bg-[#171717] text-[#FFF5E6] px-3 py-1.5 text-xs font-mono-code font-bold">
                          Sheet: {t.sheetName}
                        </div>
                        <table className="w-full text-xs border-collapse">
                          <tbody>
                            {t.rows.map((row, ri) => (
                              <tr key={ri} className="border-b border-[#171717]/15">
                                {row.map((cell, ci) => (
                                  <td key={ci} className="p-2 border-r border-[#171717]/15">
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ))}
                  {docPreview.mode === 'unsupported' && (
                    <div className="bg-white ink-border p-8 text-center max-w-lg mx-auto">
                      <h3 className="font-display font-bold text-xl mb-2">
                        Visual Preview Unavailable Locally
                      </h3>
                      <p className="text-sm text-[#171717]/75">
                        {docPreview.notice ||
                          'This binary Office document cannot be rendered safely without headless LibreOffice.'}
                      </p>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          {/* Right Panel: Per-File Print Settings */}
          <div className="lg:col-span-4 bg-[#FFF5E6] overflow-y-auto p-5 space-y-4">
            <div className="border-b-2 border-[#171717] pb-2 flex items-center justify-between">
              <h3 className="font-display font-bold text-lg">Per-File Print Settings</h3>
              {saveMsg && (
                <span className="text-xs font-mono-code font-bold text-[#2457FF] flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" /> Saved
                </span>
              )}
            </div>

            <div>
              <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                Paper Size
              </label>
              <select
                value={settings.paperSize}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    paperSize: e.target.value as PrintSettingsDTO['paperSize'],
                  }))
                }
                className="w-full px-3 py-2 bg-white ink-border text-sm font-medium"
              >
                {PAPER_SIZES.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz === 'Custom' ? 'Custom Dimensions (mm)' : PAPER_DIMENSIONS_MM[sz].label}
                  </option>
                ))}
              </select>
            </div>

            {settings.paperSize === 'Custom' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-mono-code font-bold uppercase mb-1">
                    Width (mm)
                  </label>
                  <input
                    type="number"
                    min={20}
                    max={1200}
                    value={settings.customWidthMm ?? 210}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, customWidthMm: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-1.5 bg-white ink-border text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono-code font-bold uppercase mb-1">
                    Height (mm)
                  </label>
                  <input
                    type="number"
                    min={20}
                    max={1500}
                    value={settings.customHeightMm ?? 297}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, customHeightMm: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-1.5 bg-white ink-border text-sm"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Colour Mode
                </label>
                <div className="grid grid-cols-2 ink-border bg-white">
                  {(['colour', 'bw'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, colourMode: mode }))}
                      className={`py-2 text-xs font-bold uppercase cursor-pointer ${
                        settings.colourMode === mode
                          ? 'bg-[#2457FF] text-white'
                          : 'bg-white text-[#171717]'
                      }`}
                    >
                      {mode === 'bw' ? 'B&W' : 'Colour'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Orientation
                </label>
                <div className="grid grid-cols-2 ink-border bg-white">
                  {(['portrait', 'landscape'] as const).map((ori) => (
                    <button
                      key={ori}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, orientation: ori }))}
                      className={`py-2 text-xs font-bold capitalize cursor-pointer ${
                        settings.orientation === ori
                          ? 'bg-[#FFD84D] text-[#171717]'
                          : 'bg-white text-[#171717]'
                      }`}
                    >
                      {ori}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Copies
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={settings.copies}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, copies: Math.max(1, Number(e.target.value)) }))
                  }
                  className="w-full px-3 py-2 bg-white ink-border text-sm font-mono-code font-bold"
                />
              </div>

              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Sides / Duplex
                </label>
                <select
                  value={settings.duplex}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      duplex: e.target.value as PrintSettingsDTO['duplex'],
                    }))
                  }
                  className="w-full px-2.5 py-2 bg-white ink-border text-sm"
                >
                  <option value="single">Single-sided</option>
                  <option value="double_long">Double (Long edge)</option>
                  <option value="double_short">Double (Short edge)</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-mono-code font-bold uppercase">
                  Pages to Print {pdfPageCount > 0 ? `(1–${pdfPageCount})` : ''}
                </label>
                {pdfPageCount > 1 && (
                  <span className="text-[11px] font-mono-code font-bold text-[#2457FF]">
                    {selectedPages.size}/{pdfPageCount} selected
                  </span>
                )}
              </div>
              <input
                type="text"
                value={settings.pageRange}
                disabled={isImage}
                placeholder="all or 1-3, 5"
                onChange={(e) => {
                  const val = e.target.value;
                  setSettings((s) => ({ ...s, pageRange: val }));
                  if (pdfPageCount > 0) {
                    setSelectedPages(parseRangeToSet(val, pdfPageCount));
                  }
                }}
                className="w-full px-3 py-2 bg-white ink-border text-sm font-mono-code disabled:bg-[#FFF5E6] disabled:text-[#171717]/60"
              />
              {isImage ? (
                <p className="text-[11px] font-mono-code text-[#171717]/60 mt-1">
                  Single image (1 page) — use Photo Sheet Layout below to tile multiple copies.
                </p>
              ) : pdfPageCount > 1 ? (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  <button
                    type="button"
                    onClick={selectAllPdfPages}
                    className="px-2 py-0.5 border border-[#171717] bg-white hover:bg-[#FFD84D] text-[11px] font-bold cursor-pointer"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = new Set([currentPdfPage]);
                      setSelectedPages(next);
                      setSettings((s) => ({ ...s, pageRange: `${currentPdfPage}` }));
                    }}
                    className="px-2 py-0.5 border border-[#171717] bg-white hover:bg-[#FFD84D] text-[11px] font-bold cursor-pointer"
                  >
                    Current (#{currentPdfPage})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const odd = new Set(
                        Array.from({ length: pdfPageCount }, (_, i) => i + 1).filter((p) => p % 2 === 1)
                      );
                      setSelectedPages(odd);
                      setSettings((s) => ({ ...s, pageRange: formatSetToRange(odd, pdfPageCount) }));
                    }}
                    className="px-2 py-0.5 border border-[#171717] bg-white hover:bg-[#FFD84D] text-[11px] font-bold cursor-pointer"
                  >
                    Odd
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const even = new Set(
                        Array.from({ length: pdfPageCount }, (_, i) => i + 1).filter((p) => p % 2 === 0)
                      );
                      setSelectedPages(even);
                      setSettings((s) => ({ ...s, pageRange: formatSetToRange(even, pdfPageCount) }));
                    }}
                    className="px-2 py-0.5 border border-[#171717] bg-white hover:bg-[#FFD84D] text-[11px] font-bold cursor-pointer"
                  >
                    Even
                  </button>
                </div>
              ) : (
                <p className="text-[11px] font-mono-code text-[#171717]/60 mt-1">
                  Enter pages to print (e.g. <span className="font-bold">all</span>,{' '}
                  <span className="font-bold">1-3</span>, or <span className="font-bold">1, 4, 6</span>).
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Scaling
                </label>
                <select
                  value={settings.scaling}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      scaling: e.target.value as PrintSettingsDTO['scaling'],
                    }))
                  }
                  className="w-full px-2.5 py-2 bg-white ink-border text-sm"
                >
                  <option value="fit">Fit to Page</option>
                  <option value="actual">Actual Size</option>
                  <option value="custom">Custom %</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Print Quality
                </label>
                <select
                  value={settings.printQuality}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      printQuality: e.target.value as PrintSettingsDTO['printQuality'],
                    }))
                  }
                  className="w-full px-2.5 py-2 bg-white ink-border text-sm"
                >
                  <option value="draft">Draft</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>

            {settings.scaling === 'custom' && (
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Custom Scale ({settings.customScalePercent}%)
                </label>
                <input
                  type="range"
                  min={25}
                  max={250}
                  value={settings.customScalePercent}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, customScalePercent: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </div>
            )}

            {isImage && (
              <div>
                <label className="block text-xs font-mono-code font-bold uppercase mb-1">
                  Photo Sheet Layout
                </label>
                <select
                  value={settings.photoLayout}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      photoLayout: e.target.value as PrintSettingsDTO['photoLayout'],
                    }))
                  }
                  className="w-full px-3 py-2 bg-white ink-border text-sm font-medium"
                >
                  {PHOTO_LAYOUTS.map((l) => (
                    <option key={l} value={l}>
                      {l === 'passport_grid'
                        ? 'Passport Photo Grid (35×45mm tiled)'
                        : l === 'multi_2up'
                          ? '2 Photos per Sheet'
                          : l === 'multi_4up'
                            ? '4 Photos per Sheet'
                            : l.replace('_', ' ').toUpperCase()}
                    </option>
                  ))}
                </select>
                {settings.photoLayout === 'custom_photo' && settings.paperSize !== 'Custom' && (
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <div>
                      <label className="block text-[11px] font-mono-code font-bold uppercase mb-1">
                        Photo W (mm)
                      </label>
                      <input
                        type="number"
                        min={20}
                        max={1200}
                        value={settings.customWidthMm ?? 102}
                        onChange={(e) =>
                          setSettings((s) => ({ ...s, customWidthMm: Number(e.target.value) }))
                        }
                        className="w-full px-2.5 py-1.5 bg-white ink-border text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-mono-code font-bold uppercase mb-1">
                        Photo H (mm)
                      </label>
                      <input
                        type="number"
                        min={20}
                        max={1500}
                        value={settings.customHeightMm ?? 152}
                        onChange={(e) =>
                          setSettings((s) => ({ ...s, customHeightMm: Number(e.target.value) }))
                        }
                        className="w-full px-2.5 py-1.5 bg-white ink-border text-sm"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="pt-3 border-t-2 border-[#171717] space-y-2.5">
              <button
                onClick={handleSave}
                disabled={saving}
                className="w-full ink-btn bg-[#FFD84D] text-[#171717] py-2.5 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Save Settings & Edits
              </button>
              <button
                onClick={async () => {
                  await handleSave();
                  onPrintSingle(file.id);
                }}
                className="w-full ink-btn bg-[#FF5A1F] text-[#FFF5E6] py-3 font-display font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Print This File Now
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function parseRangeToSet(rangeStr: string, total: number): Set<number> {
  const clean = (rangeStr || 'all').trim().toLowerCase();
  if (!clean || clean === 'all') {
    return new Set(Array.from({ length: total }, (_, i) => i + 1));
  }
  const set = new Set<number>();
  for (const part of clean.split(',')) {
    const t = part.trim();
    if (!t) continue;
    if (t.includes('-')) {
      const [a, b] = t.split('-').map((n) => parseInt(n, 10));
      if (!isNaN(a) && !isNaN(b)) {
        for (let p = Math.max(1, Math.min(a, b)); p <= Math.min(total, Math.max(a, b)); p++) {
          set.add(p);
        }
      }
    } else {
      const p = parseInt(t, 10);
      if (!isNaN(p) && p >= 1 && p <= total) set.add(p);
    }
  }
  return set.size > 0 ? set : new Set(Array.from({ length: total }, (_, i) => i + 1));
}

function formatSetToRange(set: Set<number>, total: number): string {
  if (set.size === total) return 'all';
  const sorted = Array.from(set).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  ranges.push(start === end ? `${start}` : `${start}-${end}`);
  return ranges.join(', ');
}

function PrintSheetPreview({
  settings,
  imgObjectUrl,
  edits,
}: {
  settings: PrintSettingsDTO;
  imgObjectUrl: string | null;
  edits: ImageEditState;
}) {
  const baseDims =
    settings.paperSize === 'Custom'
      ? { width: settings.customWidthMm ?? 210, height: settings.customHeightMm ?? 297 }
      : PAPER_DIMENSIONS_MM[settings.paperSize];
  const sheetW =
    settings.orientation === 'landscape'
      ? Math.max(baseDims.width, baseDims.height)
      : Math.min(baseDims.width, baseDims.height);
  const sheetH =
    settings.orientation === 'landscape'
      ? Math.min(baseDims.width, baseDims.height)
      : Math.max(baseDims.width, baseDims.height);

  const scale = Math.min(340 / sheetW, 380 / sheetH);
  const pxW = Math.round(sheetW * scale);
  const pxH = Math.round(sheetH * scale);

  const filterCss = `brightness(${100 + edits.brightness}%) contrast(${100 + edits.contrast}%) saturate(${
    edits.grayscale || settings.colourMode === 'bw' ? 0 : 100 + edits.saturation
  }%)`;

  const renderCells = () => {
    if (!imgObjectUrl) return null;
    if (settings.photoLayout === 'passport_grid') {
      const cols = Math.max(1, Math.floor((sheetW - 12) / 39));
      const rows = Math.max(1, Math.floor((sheetH - 12) / 49));
      const count = cols * rows;
      return (
        <div
          className="w-full h-full grid gap-1 p-2 place-items-center"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: count }).map((_, idx) => (
            <div key={idx} className="w-full h-full border border-[#171717]/25 overflow-hidden flex items-center justify-center bg-white">
              <img src={imgObjectUrl} alt="" style={{ filter: filterCss }} className="w-full h-full object-contain" />
            </div>
          ))}
        </div>
      );
    }
    if (settings.photoLayout === 'multi_2up' || settings.photoLayout === 'multi_4up') {
      const count = settings.photoLayout === 'multi_4up' ? 4 : 2;
      return (
        <div className={`w-full h-full grid gap-2 p-3 ${count === 4 ? 'grid-cols-2 grid-rows-2' : 'grid-cols-2'}`}>
          {Array.from({ length: count }).map((_, idx) => (
            <div key={idx} className="w-full h-full border border-[#171717]/15 overflow-hidden flex items-center justify-center">
              <img src={imgObjectUrl} alt="" style={{ filter: filterCss }} className="max-w-full max-h-full object-contain" />
            </div>
          ))}
        </div>
      );
    }
    return (
      <div className="w-full h-full p-3 flex items-center justify-center">
        <img
          src={imgObjectUrl}
          alt="Sheet preview"
          style={{
            filter: filterCss,
            transform: `rotate(${edits.rotateDeg}deg) scaleX(${edits.flipX ? -1 : 1}) scaleY(${edits.flipY ? -1 : 1})`,
          }}
          className="max-w-full max-h-full object-contain"
        />
      </div>
    );
  };

  return (
    <div
      style={{ width: pxW, height: pxH }}
      className="bg-white ink-border ink-shadow relative overflow-hidden"
    >
      <span className="absolute top-1 left-1.5 text-[10px] font-mono-code text-[#171717]/50 z-10">
        {Math.round(sheetW)}×{Math.round(sheetH)}mm
      </span>
      {renderCells()}
    </div>
  );
}
