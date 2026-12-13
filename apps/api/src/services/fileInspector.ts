import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import yauzl from 'yauzl';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import type { SupportedFileKind } from '@printq/shared';

export interface InspectedFile {
  originalFilename: string;
  detectedFileType: SupportedFileKind;
  detectedMime: string;
  buffer: Buffer;
  pageCount: number | null;
  previewStatus: 'supported' | 'limited' | 'unsupported';
  previewNote: string | null;
}

export interface LimitsConfig {
  maxFileSizeBytes: number;
  maxOrderSizeBytes: number;
  maxFilesPerOrder: number;
  maxZipExtractBytes: number;
  maxZipDepth: number;
}

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.bash', '.ps1', '.vbs', '.vbe',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.msi', '.scr', '.pif', '.com',
  '.jar', '.apk', '.dmg', '.pkg', '.deb', '.rpm', '.hta', '.html', '.htm',
  '.svg', '.php', '.py', '.rb', '.pl', '.reg', '.lnk', '.iso', '.sys',
]);

// Magic prefixes for dangerous binaries
function hasExecutableSignature(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // MZ (PE/DOS executable)
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  // ELF
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  // Mach-O
  if (
    (buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
    (buf[0] === 0xca && buf[1] === 0xfe && buf[2] === 0xba && buf[3] === 0xbe)
  ) {
    return true;
  }
  // Shebang script (#!)
  if (buf[0] === 0x23 && buf[1] === 0x21) return true;
  return false;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'file').replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').trim();
  return base.slice(0, 140) || 'untitled';
}

function isLikelyUtf8Text(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0) return false; // NUL byte -> binary
  }
  const text = sample.toString('utf8');
  if (text.includes('\uFFFD')) return false;
  // Reject HTML/script payloads masquerading as text
  if (/^\s*<(?:!doctype|html|script|svg|iframe)\b/i.test(text)) return false;
  return true;
}

async function inspectZipEntriesForOfficeType(buf: Buffer): Promise<'docx' | 'pptx' | 'xlsx' | 'zip'> {
  return new Promise((resolve) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        resolve('zip');
        return;
      }
      let detected: 'docx' | 'pptx' | 'xlsx' | 'zip' = 'zip';
      let checked = 0;
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        checked++;
        const name = entry.fileName.toLowerCase();
        if (name.startsWith('word/')) detected = 'docx';
        else if (name.startsWith('ppt/')) detected = 'pptx';
        else if (name.startsWith('xl/')) detected = 'xlsx';

        if (detected !== 'zip' || checked > 50) {
          zipfile.close();
          resolve(detected);
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('end', () => resolve(detected));
      zipfile.on('error', () => resolve('zip'));
    });
  });
}

async function extractSafeZipArchive(
  buf: Buffer,
  limits: LimitsConfig,
  depth: number,
  state: { totalExtractedBytes: number; totalFiles: number }
): Promise<InspectedFile[]> {
  if (depth > limits.maxZipDepth) {
    throw new Error(`ZIP archive nesting exceeds maximum depth of ${limits.maxZipDepth}`);
  }

  const entries: Array<{ fileName: string; data: Buffer }> = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(new Error('Invalid or corrupted ZIP archive'));
        return;
      }
      const collected: Array<{ fileName: string; data: Buffer }> = [];

      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        // Directory entry
        if (/\/$/.test(entry.fileName)) {
          zipfile.readEntry();
          return;
        }
        // Zip-Slip check
        const normalized = path.posix.normalize(entry.fileName.replace(/\\/g, '/'));
        if (normalized.startsWith('../') || path.posix.isAbsolute(normalized) || normalized.includes('\0')) {
          zipfile.close();
          reject(new Error(`Unsafe archive entry path blocked: ${entry.fileName}`));
          return;
        }

        // Ignore macOS resource fork files
        if (normalized.startsWith('__MACOSX/') || path.posix.basename(normalized).startsWith('._')) {
          zipfile.readEntry();
          return;
        }

        state.totalFiles++;
        if (state.totalFiles > limits.maxFilesPerOrder) {
          zipfile.close();
          reject(new Error(`Archive exceeds maximum ${limits.maxFilesPerOrder} files per order`));
          return;
        }

        if (entry.uncompressedSize > limits.maxFileSizeBytes) {
          zipfile.close();
          reject(new Error(`File inside ZIP (${entry.fileName}) exceeds maximum file size`));
          return;
        }

        // Zip bomb compression ratio check (> 100:1 for large entries)
        if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 100 && entry.uncompressedSize > 1024 * 1024) {
          zipfile.close();
          reject(new Error('Suspicious ZIP compression ratio detected (zip bomb protection)'));
          return;
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            zipfile.close();
            reject(new Error(`Could not read archive entry: ${entry.fileName}`));
            return;
          }
          const chunks: Buffer[] = [];
          let entryBytes = 0;
          readStream.on('data', (chunk: Buffer) => {
            entryBytes += chunk.length;
            state.totalExtractedBytes += chunk.length;
            if (entryBytes > limits.maxFileSizeBytes || state.totalExtractedBytes > limits.maxZipExtractBytes) {
              readStream.destroy();
              zipfile.close();
              reject(new Error('ZIP extraction exceeded maximum safe size limit'));
              return;
            }
            chunks.push(chunk);
          });
          readStream.on('end', () => {
            collected.push({ fileName: path.posix.basename(normalized), data: Buffer.concat(chunks) });
            zipfile.readEntry();
          });
          readStream.on('error', (e) => {
            zipfile.close();
            reject(e);
          });
        });
      });

      zipfile.on('end', () => resolve(collected));
      zipfile.on('error', (e) => reject(e));
    });
  });

  const results: InspectedFile[] = [];
  for (const entry of entries) {
    const subFiles = await inspectAndUnpackFile(entry.fileName, entry.data, limits, depth + 1, state);
    results.push(...subFiles);
  }
  return results;
}

export function isLibreOfficeAvailable(): boolean {
  // Checked dynamically in officeConverter.ts when needed; default hint here
  return Boolean(process.env.LIBREOFFICE_AVAILABLE === 'true');
}

export async function inspectAndUnpackFile(
  rawFilename: string,
  buffer: Buffer,
  limits: LimitsConfig,
  depth = 0,
  zipState = { totalExtractedBytes: 0, totalFiles: 0 }
): Promise<InspectedFile[]> {
  const cleanName = sanitizeFilename(rawFilename);
  const ext = path.extname(cleanName).toLowerCase();

  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw new Error(`Rejected blocked file type (${ext || 'unknown'}): ${cleanName}`);
  }
  if (buffer.length === 0) {
    throw new Error(`File "${cleanName}" is empty`);
  }
  if (buffer.length > limits.maxFileSizeBytes) {
    throw new Error(`File "${cleanName}" exceeds the ${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MB limit`);
  }
  if (hasExecutableSignature(buffer)) {
    throw new Error(`Security rejection: "${cleanName}" has an executable or script binary signature`);
  }

  const sig = await fileTypeFromBuffer(buffer);

  // 1. Images (JPG, PNG, WEBP, HEIC)
  if (sig && ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(sig.mime)) {
    // Validate image decodability with sharp
    try {
      await sharp(buffer).metadata();
    } catch {
      throw new Error(`Corrupted or unsupported image file: ${cleanName}`);
    }
    return [
      {
        originalFilename: cleanName,
        detectedFileType: 'image',
        detectedMime: sig.mime,
        buffer,
        pageCount: 1,
        previewStatus: 'supported',
        previewNote:
          sig.mime === 'image/heic' || sig.mime === 'image/heif'
            ? 'HEIC image will be transcoded safely to PNG/JPEG for universal preview and printing.'
            : null,
      },
    ];
  }

  // 2. PDF
  if (sig?.mime === 'application/pdf') {
    let pageCount = 1;
    try {
      const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      pageCount = pdfDoc.getPageCount();
    } catch {
      throw new Error(`Corrupted or unreadable PDF: ${cleanName}`);
    }
    return [
      {
        originalFilename: cleanName,
        detectedFileType: 'pdf',
        detectedMime: 'application/pdf',
        buffer,
        pageCount,
        previewStatus: 'supported',
        previewNote: null,
      },
    ];
  }

  // 3. ZIP / OOXML (DOCX, PPTX, XLSX, or printable ZIP archive)
  if (sig?.mime === 'application/zip' || sig?.ext === 'zip') {
    const kind = await inspectZipEntriesForOfficeType(buffer);
    if (kind === 'docx') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_docx',
          detectedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          buffer,
          pageCount: null,
          previewStatus: 'limited',
          previewNote: 'Safe read-only text & structure preview (macros stripped). Exact pagination uses LibreOffice when configured.',
        },
      ];
    }
    if (kind === 'xlsx') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_xlsx',
          detectedMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer,
          pageCount: null,
          previewStatus: 'limited',
          previewNote: 'Safe read-only spreadsheet grid preview (macros/scripts disabled).',
        },
      ];
    }
    if (kind === 'pptx') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_pptx',
          detectedMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          buffer,
          pageCount: null,
          previewStatus: 'limited',
          previewNote: 'PPTX slide rendering requires headless LibreOffice on the server; metadata & safe text extraction available.',
        },
      ];
    }

    // Regular ZIP archive -> unpack safely
    return extractSafeZipArchive(buffer, limits, depth, zipState);
  }

  // 4. Legacy OLE2 Office (DOC, PPT, XLS)
  if (sig?.mime === 'application/x-cfb') {
    if (ext === '.doc') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_doc',
          detectedMime: 'application/msword',
          buffer,
          pageCount: null,
          previewStatus: 'unsupported',
          previewNote: 'Legacy binary .doc preview requires headless LibreOffice on the server; macros are never executed.',
        },
      ];
    }
    if (ext === '.ppt') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_ppt',
          detectedMime: 'application/vnd.ms-powerpoint',
          buffer,
          pageCount: null,
          previewStatus: 'unsupported',
          previewNote: 'Legacy binary .ppt preview requires headless LibreOffice on the server; macros are never executed.',
        },
      ];
    }
    if (ext === '.xls') {
      return [
        {
          originalFilename: cleanName,
          detectedFileType: 'office_xls',
          detectedMime: 'application/vnd.ms-excel',
          buffer,
          pageCount: null,
          previewStatus: 'limited',
          previewNote: 'Safe read-only spreadsheet table preview (macros never executed).',
        },
      ];
    }
  }

  // 5. Plain text & CSV (verified by extension + UTF-8 check without binary/HTML)
  if (!sig && (ext === '.txt' || ext === '.csv') && isLikelyUtf8Text(buffer)) {
    return [
      {
        originalFilename: cleanName,
        detectedFileType: ext === '.csv' ? 'csv' : 'txt',
        detectedMime: ext === '.csv' ? 'text/csv' : 'text/plain',
        buffer,
        pageCount: null,
        previewStatus: 'supported',
        previewNote: null,
      },
    ];
  }

  throw new Error(`Unsupported or unrecognized file format: ${cleanName}`);
}
