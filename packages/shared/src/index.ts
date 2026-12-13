import { z } from 'zod';

export const JOB_STATUSES = [
  'uploading',
  'submitted',
  'processing',
  'ready_to_print',
  'printing',
  'completed',
  'failed',
  'expired',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const PAPER_SIZES = [
  'A4',
  'A3',
  'A5',
  'Letter',
  'Legal',
  '4x6',
  '5x7',
  'Custom',
] as const;

export type PaperSize = (typeof PAPER_SIZES)[number];

export const PAPER_DIMENSIONS_MM: Record<Exclude<PaperSize, 'Custom'>, { width: number; height: number; label: string }> = {
  A4: { width: 210, height: 297, label: 'A4 (210 × 297 mm)' },
  A3: { width: 297, height: 420, label: 'A3 (297 × 420 mm)' },
  A5: { width: 148, height: 210, label: 'A5 (148 × 210 mm)' },
  Letter: { width: 215.9, height: 279.4, label: 'Letter (8.5 × 11 in)' },
  Legal: { width: 215.9, height: 355.6, label: 'Legal (8.5 × 14 in)' },
  '4x6': { width: 101.6, height: 152.4, label: '4×6 Photo (102 × 152 mm)' },
  '5x7': { width: 127, height: 177.8, label: '5×7 Photo (127 × 178 mm)' },
};

export const COLOUR_MODES = ['colour', 'bw'] as const;
export type ColourMode = (typeof COLOUR_MODES)[number];

export const ORIENTATIONS = ['portrait', 'landscape'] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

export const DUPLEX_MODES = ['single', 'double_long', 'double_short'] as const;
export type DuplexMode = (typeof DUPLEX_MODES)[number];

export const SCALING_MODES = ['fit', 'actual', 'custom'] as const;
export type ScalingMode = (typeof SCALING_MODES)[number];

export const PHOTO_LAYOUTS = [
  'single',
  'passport_grid',
  'multi_2up',
  'multi_4up',
  'photo_4x6',
  'photo_5x7',
  'custom_photo',
] as const;
export type PhotoLayout = (typeof PHOTO_LAYOUTS)[number];

export const PRINT_QUALITIES = ['draft', 'normal', 'high'] as const;
export type PrintQuality = (typeof PRINT_QUALITIES)[number];

export const SUPPORTED_FILE_KINDS = [
  'image',
  'pdf',
  'office_docx',
  'office_doc',
  'office_pptx',
  'office_ppt',
  'office_xlsx',
  'office_xls',
  'csv',
  'txt',
] as const;
export type SupportedFileKind = (typeof SUPPORTED_FILE_KINDS)[number];

export interface ImageEditState {
  rotateDeg: number; // 0, 90, 180, 270 or fine angle
  brightness: number; // -100 to 100, default 0
  contrast: number; // -100 to 100, default 0
  saturation: number; // -100 to 100, default 0
  grayscale: boolean;
  flipX: boolean;
  flipY: boolean;
  crop?: {
    x: number; // normalized 0..1
    y: number; // normalized 0..1
    width: number; // normalized 0..1
    height: number; // normalized 0..1
  } | null;
  aspectPreset?: string;
  targetWidthPx?: number | null;
  targetHeightPx?: number | null;
}

export const DEFAULT_IMAGE_EDITS: ImageEditState = {
  rotateDeg: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  grayscale: false,
  flipX: false,
  flipY: false,
  crop: null,
  aspectPreset: 'free',
  targetWidthPx: null,
  targetHeightPx: null,
};

export interface PrintSettingsDTO {
  id: string;
  fileId: string;
  paperSize: PaperSize;
  customWidthMm: number | null;
  customHeightMm: number | null;
  colourMode: ColourMode;
  orientation: Orientation;
  duplex: DuplexMode;
  copies: number;
  pageRange: string;
  scaling: ScalingMode;
  customScalePercent: number;
  printQuality: PrintQuality;
  photoLayout: PhotoLayout;
  updatedAt: string;
}

export interface TemporaryFileDTO {
  id: string;
  jobId: string;
  originalFilename: string;
  detectedFileType: SupportedFileKind;
  detectedMime: string;
  fileSize: number;
  pageCount: number | null;
  processingStatus: 'pending' | 'ready' | 'failed' | 'deleted';
  previewStatus: 'supported' | 'limited' | 'unsupported';
  previewNote: string | null;
  edits: ImageEditState;
  printSettings: PrintSettingsDTO;
  createdAt: string;
  expiresAt: string;
  deletedAt: string | null;
}

export interface PrintJobDTO {
  id: string;
  shopId: string;
  jobReference: string;
  customerNote: string | null;
  status: JobStatus;
  fileCount: number;
  totalSizeBytes: number;
  errorMessage: string | null;
  createdAt: string;
  expiresAt: string;
  completedAt: string | null;
  files?: TemporaryFileDTO[];
}

export interface ShopDTO {
  id: string;
  ownerId: string;
  shopName: string;
  shopSlug: string;
  address: string | null;
  welcomeMessage: string | null;
  qrCodeIdentifier: string;
  retentionMinutes: number;
  autoDeleteAfterPrint: boolean;
  maxFileSizeMb: number;
  maxOrderSizeMb: number;
  maxFilesPerOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PrinterDTO {
  id: string;
  shopId: string;
  printerName: string;
  connectionType: 'browser' | 'local_agent';
  connectionStatus: 'online' | 'offline' | 'printing' | 'error';
  capabilities: Record<string, unknown>;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface PlatformLimitsDTO {
  maxFileSizeMb: number;
  maxOrderSizeMb: number;
  maxFilesPerOrder: number;
  maxZipExtractMb: number;
  maxZipDepth: number;
  defaultRetentionMinutes: number;
}

// Validation schemas
export const registerSchema = z.object({
  shopName: z.string().trim().min(2, 'Shop name must be at least 2 characters').max(100),
  ownerName: z.string().trim().min(2, 'Owner name must be at least 2 characters').max(100),
  email: z.string().trim().email('Valid email is required').max(160),
  phone: z.string().trim().min(7, 'Phone number is required').max(25),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  address: z.string().trim().max(240).optional().or(z.literal('')),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const updatePrintSettingsSchema = z.object({
  paperSize: z.enum(PAPER_SIZES).optional(),
  customWidthMm: z.number().min(20).max(1200).nullable().optional(),
  customHeightMm: z.number().min(20).max(1500).nullable().optional(),
  colourMode: z.enum(COLOUR_MODES).optional(),
  orientation: z.enum(ORIENTATIONS).optional(),
  duplex: z.enum(DUPLEX_MODES).optional(),
  copies: z.number().int().min(1).max(200).optional(),
  pageRange: z.string().trim().max(100).optional(),
  scaling: z.enum(SCALING_MODES).optional(),
  customScalePercent: z.number().int().min(10).max(400).optional(),
  printQuality: z.enum(PRINT_QUALITIES).optional(),
  photoLayout: z.enum(PHOTO_LAYOUTS).optional(),
});

export const imageEditsSchema = z.object({
  rotateDeg: z.number().min(-360).max(360),
  brightness: z.number().min(-100).max(100),
  contrast: z.number().min(-100).max(100),
  saturation: z.number().min(-100).max(100),
  grayscale: z.boolean(),
  flipX: z.boolean(),
  flipY: z.boolean(),
  crop: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      width: z.number().min(0.01).max(1),
      height: z.number().min(0.01).max(1),
    })
    .nullable()
    .optional(),
  aspectPreset: z.string().max(40).optional(),
  targetWidthPx: z.number().int().min(16).max(12000).nullable().optional(),
  targetHeightPx: z.number().int().min(16).max(12000).nullable().optional(),
});
