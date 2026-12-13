import sharp from 'sharp';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  DEFAULT_IMAGE_EDITS,
  PAPER_DIMENSIONS_MM,
  type ImageEditState,
  type PrintSettingsDTO,
  type SupportedFileKind,
} from '@printq/shared';
import { convertOfficeToPdfWithLibreOffice } from './officePreview.js';

const MM_TO_PT = 72 / 25.4;

export function getPaperSizePt(settings: PrintSettingsDTO): { width: number; height: number } {
  let wMm = 210;
  let hMm = 297;
  if (settings.paperSize === 'Custom') {
    wMm = settings.customWidthMm ?? 210;
    hMm = settings.customHeightMm ?? 297;
  } else {
    const dims = PAPER_DIMENSIONS_MM[settings.paperSize];
    wMm = dims.width;
    hMm = dims.height;
  }

  if (settings.orientation === 'landscape') {
    return { width: Math.max(wMm, hMm) * MM_TO_PT, height: Math.min(wMm, hMm) * MM_TO_PT };
  }
  return { width: Math.min(wMm, hMm) * MM_TO_PT, height: Math.max(wMm, hMm) * MM_TO_PT };
}

export function parsePageRange(rangeStr: string, totalPages: number): number[] {
  const clean = (rangeStr || 'all').trim().toLowerCase();
  if (!clean || clean === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const indices = new Set<number>();
  for (const part of clean.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [aStr, bStr] = trimmed.split('-');
      const a = Number.parseInt(aStr, 10);
      const b = Number.parseInt(bStr, 10);
      if (!Number.isNaN(a) && !Number.isNaN(b)) {
        const start = Math.max(1, Math.min(a, b));
        const end = Math.min(totalPages, Math.max(a, b));
        for (let p = start; p <= end; p++) indices.add(p - 1);
      }
    } else {
      const p = Number.parseInt(trimmed, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= totalPages) {
        indices.add(p - 1);
      }
    }
  }
  const sorted = Array.from(indices).sort((a, b) => a - b);
  return sorted.length > 0 ? sorted : Array.from({ length: totalPages }, (_, i) => i);
}

export async function renderEditedImageBuffer(
  rawBuffer: Buffer,
  editsInput: Partial<ImageEditState> | null | undefined,
  forceGrayscale = false
): Promise<{ pngBuffer: Buffer; width: number; height: number }> {
  const edits: ImageEditState = { ...DEFAULT_IMAGE_EDITS, ...(editsInput || {}) };
  let pipeline = sharp(rawBuffer).rotate(); // respect EXIF orientation first

  const meta = await pipeline.metadata();
  const srcWidth = meta.width || 1000;
  const srcHeight = meta.height || 1000;

  if (edits.crop && edits.crop.width > 0 && edits.crop.height > 0) {
    const left = Math.max(0, Math.round(edits.crop.x * srcWidth));
    const top = Math.max(0, Math.round(edits.crop.y * srcHeight));
    const width = Math.max(1, Math.min(srcWidth - left, Math.round(edits.crop.width * srcWidth)));
    const height = Math.max(1, Math.min(srcHeight - top, Math.round(edits.crop.height * srcHeight)));
    pipeline = pipeline.extract({ left, top, width, height });
  }

  if (edits.flipX) pipeline = pipeline.flop();
  if (edits.flipY) pipeline = pipeline.flip();
  if (edits.rotateDeg && edits.rotateDeg !== 0) {
    pipeline = pipeline.rotate(edits.rotateDeg, { background: { r: 255, g: 255, b: 255, alpha: 1 } });
  }

  if (edits.targetWidthPx || edits.targetHeightPx) {
    pipeline = pipeline.resize(edits.targetWidthPx ?? null, edits.targetHeightPx ?? null, {
      fit: 'inside',
    });
  }

  const brightnessFactor = Math.max(0.2, 1 + (edits.brightness || 0) / 100);
  const saturationFactor = Math.max(0, 1 + (edits.saturation || 0) / 100);
  if (edits.brightness !== 0 || edits.saturation !== 0) {
    pipeline = pipeline.modulate({ brightness: brightnessFactor, saturation: saturationFactor });
  }

  if (edits.contrast && edits.contrast !== 0) {
    const a = Math.max(0.2, 1 + edits.contrast / 100);
    const b = 128 * (1 - a);
    pipeline = pipeline.linear(a, b);
  }

  if (edits.grayscale || forceGrayscale) {
    pipeline = pipeline.grayscale();
  }

  const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
  return { pngBuffer: data, width: info.width, height: info.height };
}

function drawFittedImage(
  page: ReturnType<PDFDocument['addPage']>,
  embeddedImg: Awaited<ReturnType<PDFDocument['embedPng']>>,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  scaling: PrintSettingsDTO['scaling'],
  customScalePercent: number
) {
  const imgW = embeddedImg.width;
  const imgH = embeddedImg.height;
  let drawW = boxW;
  let drawH = boxH;

  if (scaling === 'actual') {
    // Assume 96dpi -> 72/96 = 0.75 pt/px, or 300dpi if large
    const ptPerPx = imgW > 1800 ? 72 / 300 : 72 / 96;
    drawW = imgW * ptPerPx;
    drawH = imgH * ptPerPx;
  } else {
    const scale = Math.min(boxW / imgW, boxH / imgH) * (scaling === 'custom' ? customScalePercent / 100 : 1);
    drawW = imgW * scale;
    drawH = imgH * scale;
  }

  const x = boxX + (boxW - drawW) / 2;
  const y = boxY + (boxH - drawH) / 2;
  page.drawImage(embeddedImg, { x, y, width: drawW, height: drawH });
}

export interface PrintableSourceItem {
  filename: string;
  fileType: SupportedFileKind;
  buffer: Buffer;
  edits: ImageEditState;
  settings: PrintSettingsDTO;
}

export async function buildPrintReadyPdf(items: PrintableSourceItem[]): Promise<{
  pdfBuffer: Buffer;
  warnings: string[];
}> {
  const outDoc = await PDFDocument.create();
  const font = await outDoc.embedFont(StandardFonts.Courier);
  const warnings: string[] = [];

  for (const item of items) {
    const { settings } = item;
    const copies = Math.max(1, Math.min(200, settings.copies || 1));
    const targetSize = getPaperSizePt(settings);

    if (item.fileType === 'image') {
      const { pngBuffer } = await renderEditedImageBuffer(
        item.buffer,
        item.edits,
        settings.colourMode === 'bw'
      );
      const embedded = await outDoc.embedPng(pngBuffer);

      for (let c = 0; c < copies; c++) {
        const page = outDoc.addPage([targetSize.width, targetSize.height]);
        const margin = 18; // ~6.3mm safe print margin

        if (settings.photoLayout === 'passport_grid') {
          // Standard 35x45mm passport photos tiled cleanly on the sheet
          const cellW = 35 * MM_TO_PT;
          const cellH = 45 * MM_TO_PT;
          const gap = 4 * MM_TO_PT;
          const cols = Math.max(1, Math.floor((targetSize.width - 2 * margin + gap) / (cellW + gap)));
          const rows = Math.max(1, Math.floor((targetSize.height - 2 * margin + gap) / (cellH + gap)));
          const totalGridW = cols * cellW + (cols - 1) * gap;
          const totalGridH = rows * cellH + (rows - 1) * gap;
          const startX = (targetSize.width - totalGridW) / 2;
          const startY = (targetSize.height - totalGridH) / 2;

          for (let r = 0; r < rows; r++) {
            for (let col = 0; col < cols; col++) {
              const bx = startX + col * (cellW + gap);
              const by = startY + r * (cellH + gap);
              page.drawRectangle({
                x: bx,
                y: by,
                width: cellW,
                height: cellH,
                borderColor: rgb(0.8, 0.8, 0.8),
                borderWidth: 0.5,
              });
              drawFittedImage(page, embedded, bx + 1, by + 1, cellW - 2, cellH - 2, 'fit', 100);
            }
          }
        } else if (settings.photoLayout === 'multi_2up' || settings.photoLayout === 'multi_4up') {
          const cols = 2;
          const rows = settings.photoLayout === 'multi_4up' ? 2 : 1;
          const gap = 12;
          const cellW = (targetSize.width - margin * 2 - gap * (cols - 1)) / cols;
          const cellH = (targetSize.height - margin * 2 - gap * (rows - 1)) / rows;
          for (let r = 0; r < rows; r++) {
            for (let col = 0; col < cols; col++) {
              const bx = margin + col * (cellW + gap);
              const by = margin + r * (cellH + gap);
              drawFittedImage(page, embedded, bx, by, cellW, cellH, 'fit', 100);
            }
          }
        } else if (
          settings.photoLayout === 'photo_4x6' ||
          settings.photoLayout === 'photo_5x7' ||
          settings.photoLayout === 'custom_photo'
        ) {
          let boxW = 101.6 * MM_TO_PT;
          let boxH = 152.4 * MM_TO_PT;
          if (settings.photoLayout === 'photo_5x7') {
            boxW = 127 * MM_TO_PT;
            boxH = 177.8 * MM_TO_PT;
          } else if (settings.photoLayout === 'custom_photo') {
            boxW = (settings.customWidthMm ?? 101.6) * MM_TO_PT;
            boxH = (settings.customHeightMm ?? 152.4) * MM_TO_PT;
          }
          if (settings.orientation === 'landscape' && boxH > boxW) {
            [boxW, boxH] = [boxH, boxW];
          }
          const availW = Math.min(boxW, targetSize.width - margin * 2);
          const availH = Math.min(boxH, targetSize.height - margin * 2);
          const bx = (targetSize.width - availW) / 2;
          const by = (targetSize.height - availH) / 2;
          drawFittedImage(page, embedded, bx, by, availW, availH, 'fit', 100);
        } else {
          drawFittedImage(
            page,
            embedded,
            margin,
            margin,
            targetSize.width - margin * 2,
            targetSize.height - margin * 2,
            settings.scaling,
            settings.customScalePercent
          );
        }
      }
      continue;
    }

    if (item.fileType === 'pdf') {
      const srcDoc = await PDFDocument.load(item.buffer, { ignoreEncryption: true });
      const selectedIndices = parsePageRange(settings.pageRange, srcDoc.getPageCount());
      const embeddedPages = await outDoc.embedPages(selectedIndices.map((idx) => srcDoc.getPage(idx)));

      for (let c = 0; c < copies; c++) {
        for (let i = 0; i < embeddedPages.length; i++) {
          const ep = embeddedPages[i];
          const page = outDoc.addPage([targetSize.width, targetSize.height]);
          const scaleFactor =
            settings.scaling === 'actual'
              ? 1
              : Math.min(targetSize.width / ep.width, targetSize.height / ep.height) *
                (settings.scaling === 'custom' ? settings.customScalePercent / 100 : 1);
          const drawW = ep.width * scaleFactor;
          const drawH = ep.height * scaleFactor;
          const x = (targetSize.width - drawW) / 2;
          const y = (targetSize.height - drawH) / 2;
          const rot = item.edits?.rotateDeg ? degrees(item.edits.rotateDeg) : undefined;
          page.drawPage(ep, { x, y, width: drawW, height: drawH, rotate: rot });
        }
      }
      continue;
    }

    if (item.fileType === 'txt' || item.fileType === 'csv') {
      const text = item.buffer.toString('utf8');
      const lines = text.split(/\r?\n/);
      const margin = 36;
      const fontSize = 9.5;
      const lineHeight = 13;
      const maxCharsPerLine = Math.max(40, Math.floor((targetSize.width - margin * 2) / (fontSize * 0.6)));
      const wrapped: string[] = [];
      for (const rawLine of lines) {
        if (rawLine.length === 0) {
          wrapped.push('');
          continue;
        }
        for (let pos = 0; pos < rawLine.length; pos += maxCharsPerLine) {
          wrapped.push(rawLine.slice(pos, pos + maxCharsPerLine).replace(/[^\x20-\x7E]/g, '?'));
        }
      }
      const linesPerPage = Math.max(10, Math.floor((targetSize.height - margin * 2) / lineHeight));

      for (let c = 0; c < copies; c++) {
        for (let i = 0; i < wrapped.length || i === 0; i += linesPerPage) {
          const page = outDoc.addPage([targetSize.width, targetSize.height]);
          const slice = wrapped.slice(i, i + linesPerPage);
          let y = targetSize.height - margin - fontSize;
          for (const line of slice) {
            page.drawText(line, { x: margin, y, size: fontSize, font, color: rgb(0.09, 0.09, 0.09) });
            y -= lineHeight;
          }
        }
      }
      continue;
    }

    // Office document: try LibreOffice conversion
    const convertedPdf = await convertOfficeToPdfWithLibreOffice(item.buffer, item.filename);
    if (convertedPdf) {
      const srcDoc = await PDFDocument.load(convertedPdf);
      const selectedIndices = parsePageRange(settings.pageRange, srcDoc.getPageCount());
      const embeddedPages = await outDoc.embedPages(selectedIndices.map((idx) => srcDoc.getPage(idx)));
      for (let c = 0; c < copies; c++) {
        for (const ep of embeddedPages) {
          const page = outDoc.addPage([targetSize.width, targetSize.height]);
          const scaleFactor = Math.min(targetSize.width / ep.width, targetSize.height / ep.height);
          const drawW = ep.width * scaleFactor;
          const drawH = ep.height * scaleFactor;
          page.drawPage(ep, {
            x: (targetSize.width - drawW) / 2,
            y: (targetSize.height - drawH) / 2,
            width: drawW,
            height: drawH,
          });
        }
      }
    } else {
      warnings.push(
        `Skipped "${item.filename}" in PDF bundle because server-side Office-to-PDF conversion (LibreOffice) is not installed in this environment.`
      );
    }
  }

  if (outDoc.getPageCount() === 0) {
    throw new Error(
      warnings[0] || 'No printable pages could be generated from the selected files.'
    );
  }

  const pdfBytes = await outDoc.save();
  return { pdfBuffer: Buffer.from(pdfBytes), warnings };
}
