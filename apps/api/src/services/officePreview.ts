import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { SupportedFileKind } from '@printq/shared';
import { newId } from '../utils/crypto.js';

const execFileAsync = promisify(execFile);

let cachedSofficePath: string | null | undefined;

export async function findLibreOfficeBinary(): Promise<string | null> {
  if (cachedSofficePath !== undefined) return cachedSofficePath;
  const candidates =
    process.platform === 'win32'
      ? [
          'soffice',
          'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
          'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
        ]
      : ['soffice', 'libreoffice'];

  for (const bin of candidates) {
    try {
      await execFileAsync(bin, ['--version'], { timeout: 3000 });
      cachedSofficePath = bin;
      return bin;
    } catch {
      // try next
    }
  }
  cachedSofficePath = null;
  return null;
}

export async function convertOfficeToPdfWithLibreOffice(
  buffer: Buffer,
  filename: string
): Promise<Buffer | null> {
  const soffice = await findLibreOfficeBinary();
  if (!soffice) return null;

  const workDir = path.join(os.tmpdir(), `printq-lo-${newId()}`);
  await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
  const ext = path.extname(filename) || '.bin';
  const inputPath = path.join(workDir, `input${ext}`);
  const outPdfPath = path.join(workDir, 'input.pdf');

  try {
    await fs.writeFile(inputPath, buffer, { mode: 0o600 });
    await execFileAsync(
      soffice,
      [
        '--headless',
        '--norestore',
        '--nofirststartwizard',
        '--convert-to',
        'pdf',
        '--outdir',
        workDir,
        inputPath,
      ],
      { timeout: 30000 }
    );
    const pdfBuffer = await fs.readFile(outPdfPath);
    return pdfBuffer;
  } catch {
    return null;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface SafeDocumentPreview {
  mode: 'text' | 'table' | 'html_safe' | 'pdf_converted' | 'unsupported';
  libreOfficeAvailable: boolean;
  textContent?: string;
  htmlContent?: string;
  tables?: Array<{ sheetName: string; rows: string[][] }>;
  notice: string | null;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeBasicHtml(html: string): string {
  // Strip any script/style/iframe/object/on* attributes conservatively; mammoth outputs simple semantic tags
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}

export async function generateSafeDocumentPreview(
  buffer: Buffer,
  fileType: SupportedFileKind,
  filename: string
): Promise<SafeDocumentPreview> {
  const hasLO = Boolean(await findLibreOfficeBinary());

  if (fileType === 'txt') {
    return {
      mode: 'text',
      libreOfficeAvailable: hasLO,
      textContent: buffer.toString('utf8').slice(0, 200000),
      notice: null,
    };
  }

  if (fileType === 'csv') {
    const raw = buffer.toString('utf8').slice(0, 200000);
    const wb = XLSX.read(raw, { type: 'string', raw: true });
    const firstSheet = wb.SheetNames[0];
    const rows = firstSheet
      ? (XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { header: 1, defval: '' }) as unknown[][])
          .slice(0, 250)
          .map((r) => r.map((c) => String(c ?? '')))
      : [];
    return {
      mode: 'table',
      libreOfficeAvailable: hasLO,
      tables: [{ sheetName: 'CSV Data', rows }],
      notice: rows.length >= 250 ? 'Preview truncated to first 250 rows; full file will be printed.' : null,
    };
  }

  if (fileType === 'office_docx') {
    try {
      const result = await mammoth.convertToHtml({ buffer });
      return {
        mode: 'html_safe',
        libreOfficeAvailable: hasLO,
        htmlContent: sanitizeBasicHtml(result.value),
        notice: hasLO
          ? 'Read-only safe preview (macros ignored). Print engine uses LibreOffice PDF conversion.'
          : 'Safe read-only text & structure preview (macros ignored). Exact page layout rendering requires LibreOffice on the server.',
      };
    } catch {
      return {
        mode: 'unsupported',
        libreOfficeAvailable: hasLO,
        notice: 'Could not extract safe preview from this DOCX file.',
      };
    }
  }

  if (fileType === 'office_xlsx' || fileType === 'office_xls') {
    try {
      const wb = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false });
      const tables = wb.SheetNames.slice(0, 6).map((name) => {
        const rows = (XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' }) as unknown[][])
          .slice(0, 150)
          .map((r) => r.slice(0, 30).map((c) => String(c ?? '')));
        return { sheetName: escapeHtml(name), rows };
      });
      return {
        mode: 'table',
        libreOfficeAvailable: hasLO,
        tables,
        notice: 'Safe read-only cell value preview (macros & scripts never executed).',
      };
    } catch {
      return {
        mode: 'unsupported',
        libreOfficeAvailable: hasLO,
        notice: 'Could not safely inspect spreadsheet sheets.',
      };
    }
  }

  // DOC, PPT, PPTX
  if (hasLO) {
    return {
      mode: 'pdf_converted',
      libreOfficeAvailable: true,
      notice: `Converted safely via headless LibreOffice (macros disabled) for ${filename}.`,
    };
  }

  return {
    mode: 'unsupported',
    libreOfficeAvailable: false,
    notice: `Exact visual preview for ${fileType.replace('office_', '').toUpperCase()} requires headless LibreOffice on the server. Macros are never executed. Deploy with the included Docker configuration (Render) or install LibreOffice locally to enable exact server-side PDF rendering.`,
  };
}
