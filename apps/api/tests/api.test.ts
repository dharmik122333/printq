import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../src/index.js';
import { initDatabase, closeDatabase, query } from '../src/db/index.js';
import { config } from '../src/config.js';
import { runExpirationSweep } from '../src/services/ephemeralStorage.js';

// Minimal valid ZIP builder (STORE method 0) for testing safe ZIP unpacking & Zip-Slip rejection
function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // method 0 (store)
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc >>> 0, 14);
    localHeader.writeUInt32LE(entry.data.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc >>> 0, 16);
    centralHeader.writeUInt32LE(entry.data.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + entry.data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function crc32(buf: Buffer): number {
  return zlib.crc32 ? zlib.crc32(buf) : 0;
}

let server: http.Server;
let baseUrl: string;
const testTempDir = path.join(os.tmpdir(), `printq-test-vault-${Date.now()}`);

test.before(async () => {
  config.ephemeralDir = testTempDir;
  config.inMemoryThresholdBytes = 10; // force disk AES-256-GCM vault for test 1
  config.platformAdminKey = 'test-platform-admin-secret';
  await initDatabase({ memoryOnly: true });
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDatabase();
  await fs.rm(testTempDir, { recursive: true, force: true }).catch(() => {});
});

test('End-to-end PrintQ workflow: auth, tenant isolation, upload validation, encrypted ephemeral storage, print bundle, auto-delete & expiration sweep', async () => {
  // 1. Register Shop A & Shop B
  const regA = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Studio Ink Alpha',
      ownerName: 'Aarav Patel',
      email: 'alpha@printq.test',
      phone: '9876543210',
      password: 'Password123!',
      address: '42 Press Lane',
    }),
  });
  assert.equal(regA.status, 201);
  const dataA = (await regA.json()) as { token: string; shop: { id: string; shopSlug: string } };
  assert.ok(dataA.token);
  assert.ok(dataA.shop.shopSlug);

  const regB = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Beta Press',
      ownerName: 'Maya Rao',
      email: 'beta@printq.test',
      phone: '9876543211',
      password: 'Password123!',
    }),
  });
  assert.equal(regB.status, 201);
  const dataB = (await regB.json()) as { token: string; shop: { id: string; shopSlug: string } };

  // 2. QR generation for Shop A
  const qrRes = await fetch(`${baseUrl}/api/shop/qr`, {
    headers: { Authorization: `Bearer ${dataA.token}` },
  });
  assert.equal(qrRes.status, 200);
  const qrJson = (await qrRes.json()) as { svg: string; uploadUrl: string };
  assert.ok(qrJson.svg.includes('<svg'));
  assert.ok(qrJson.uploadUrl.includes(dataA.shop.shopSlug));

  // 3. Reject dangerous executable upload (MZ binary disguised as .png)
  const exeForm = new FormData();
  const fakeExe = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
  exeForm.append('files', new Blob([fakeExe], { type: 'image/png' }), 'malware.png');
  const exeUpload = await fetch(`${baseUrl}/api/public/shops/${dataA.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: exeForm,
  });
  assert.equal(exeUpload.status, 400);
  const exeErr = (await exeUpload.json()) as { error: string };
  assert.match(exeErr.error, /executable|signature/i);

  // 4. Reject Zip-Slip path traversal inside ZIP
  const badZip = buildZipBuffer([{ name: '../../evil.txt', data: Buffer.from('bad') }]);
  const badZipForm = new FormData();
  badZipForm.append('files', new Blob([badZip], { type: 'application/zip' }), 'bad.zip');
  const badZipRes = await fetch(`${baseUrl}/api/public/shops/${dataA.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: badZipForm,
  });
  assert.equal(badZipRes.status, 400);

  // 5. Valid Customer Upload: 1 PNG image + 2-page PDF + 1 TXT inside a ZIP
  const pngBuf = await sharp({
    create: { width: 200, height: 300, channels: 3, background: { r: 255, g: 90, b: 31 } },
  })
    .png()
    .toBuffer();

  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([595, 842]).drawText('PrintQ Page 1');
  pdfDoc.addPage([595, 842]).drawText('PrintQ Page 2');
  const pdfBuf = Buffer.from(await pdfDoc.save());

  const validZip = buildZipBuffer([
    { name: 'notes.txt', data: Buffer.from('Hello PrintQ privacy world!\nLine 2') },
  ]);

  const goodForm = new FormData();
  goodForm.append('files', new Blob([pngBuf], { type: 'image/png' }), 'passport_photo.png');
  goodForm.append('files', new Blob([pdfBuf], { type: 'application/pdf' }), 'contract.pdf');
  goodForm.append('files', new Blob([validZip], { type: 'application/zip' }), 'bundle.zip');
  goodForm.append('customerNote', '2 copies passport please');

  const uploadRes = await fetch(`${baseUrl}/api/public/shops/${dataA.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: goodForm,
  });
  assert.equal(uploadRes.status, 201);
  const uploadJson = (await uploadRes.json()) as {
    jobId: string;
    jobReference: string;
    accessToken: string;
    fileCount: number;
  };
  assert.equal(uploadJson.fileCount, 3);
  assert.ok(uploadJson.jobReference.startsWith('PQ-'));

  // 6. Verify files on disk are AES-256-GCM encrypted (plaintext NOT on disk)
  const vaultFiles = await fs.readdir(testTempDir);
  assert.equal(vaultFiles.length, 3);
  for (const vf of vaultFiles) {
    const raw = await fs.readFile(path.join(testTempDir, vf));
    assert.equal(raw.includes(Buffer.from('Hello PrintQ privacy world')), false);
    assert.equal(raw.includes(Buffer.from('%PDF-')), false);
  }

  // 7. Tenant Isolation: Shop B CANNOT list or preview Shop A's job/files
  const shopBJobs = await fetch(`${baseUrl}/api/owner/jobs`, {
    headers: { Authorization: `Bearer ${dataB.token}` },
  });
  const shopBData = (await shopBJobs.json()) as { jobs: Array<{ id: string }> };
  assert.equal(shopBData.jobs.length, 0);

  const shopAJobs = await fetch(`${baseUrl}/api/owner/jobs`, {
    headers: { Authorization: `Bearer ${dataA.token}` },
  });
  const shopAData = (await shopAJobs.json()) as {
    jobs: Array<{
      id: string;
      files: Array<{ id: string; detectedFileType: string }>;
    }>;
  };
  assert.equal(shopAData.jobs.length, 1);
  const firstFileId = shopAData.jobs[0].files[0].id;

  const crossTenantPreview = await fetch(`${baseUrl}/api/owner/files/${firstFileId}/preview`, {
    headers: { Authorization: `Bearer ${dataB.token}` },
  });
  assert.equal(crossTenantPreview.status, 404);

  // 8. Owner updates image edits & print settings (passport grid + B&W + 2 copies)
  const editRes = await fetch(`${baseUrl}/api/owner/files/${firstFileId}/edits`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${dataA.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      rotateDeg: 90,
      brightness: 10,
      contrast: 5,
      saturation: 0,
      grayscale: false,
      flipX: false,
      flipY: false,
      crop: null,
    }),
  });
  assert.equal(editRes.status, 200);

  const settingsRes = await fetch(`${baseUrl}/api/owner/files/${firstFileId}/settings`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${dataA.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      paperSize: 'A4',
      colourMode: 'bw',
      photoLayout: 'passport_grid',
      copies: 1,
    }),
  });
  assert.equal(settingsRes.status, 200);

  // 9. Generate unified print-ready PDF bundle for the entire order
  const bundleRes = await fetch(`${baseUrl}/api/owner/jobs/${uploadJson.jobId}/print-bundle`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${dataA.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  assert.equal(bundleRes.status, 200);
  assert.equal(bundleRes.headers.get('content-type'), 'application/pdf');
  const bundledPdfBuf = Buffer.from(await bundleRes.arrayBuffer());
  const parsedOutPdf = await PDFDocument.load(bundledPdfBuf);
  // 1 passport sheet + 2 PDF pages + 1 TXT page = 4 pages
  assert.equal(parsedOutPdf.getPageCount(), 4);

  // 10. Mark job completed -> verifies immediate encrypted file deletion from disk!
  const completeRes = await fetch(`${baseUrl}/api/owner/jobs/${uploadJson.jobId}/status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${dataA.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ status: 'completed' }),
  });
  assert.equal(completeRes.status, 200);
  const completeJson = (await completeRes.json()) as { filesDeleted: boolean };
  assert.equal(completeJson.filesDeleted, true);

  const remainingVault = await fs.readdir(testTempDir);
  assert.equal(remainingVault.length, 0);

  // 11. Preview after deletion returns 410 Gone
  const deletedPreview = await fetch(`${baseUrl}/api/owner/files/${firstFileId}/preview`, {
    headers: { Authorization: `Bearer ${dataA.token}` },
  });
  assert.equal(deletedPreview.status, 410);

  // 12. Test expiration sweep deletes abandoned expired jobs even if owner closes browser
  const expForm = new FormData();
  expForm.append('files', new Blob([pngBuf], { type: 'image/png' }), 'abandoned.png');
  const expUpload = await fetch(`${baseUrl}/api/public/shops/${dataA.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: expForm,
  });
  assert.equal(expUpload.status, 201);
  const expJson = (await expUpload.json()) as { jobId: string };
  assert.equal((await fs.readdir(testTempDir)).length, 1);

  await query(`UPDATE print_jobs SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [
    expJson.jobId,
  ]);
  const sweep = await runExpirationSweep();
  assert.equal(sweep.expiredJobs, 1);
  assert.equal((await fs.readdir(testTempDir)).length, 0);
});

test('Password reset, safe CSV/XLSX preview, and Local Print Agent dispatch + auto-purge', async () => {
  // 1. Register shop C
  const regC = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Gamma Print Lab',
      ownerName: 'Kabir Sen',
      email: 'gamma@printq.test',
      phone: '9998887776',
      password: 'OldPassword1!',
    }),
  });
  assert.equal(regC.status, 201);
  const dataC = (await regC.json()) as { token: string; shop: { shopSlug: string } };

  // 2. Password recovery flow
  const forgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'gamma@printq.test' }),
  });
  assert.equal(forgot.status, 200);
  const forgotJson = (await forgot.json()) as { devResetToken?: string };
  assert.ok(forgotJson.devResetToken);

  const reset = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: forgotJson.devResetToken,
      newPassword: 'NewPassword2!',
    }),
  });
  assert.equal(reset.status, 200);

  const loginNew = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'gamma@printq.test', password: 'NewPassword2!' }),
  });
  assert.equal(loginNew.status, 200);
  const { token: freshToken } = (await loginNew.json()) as { token: string };

  // 3. Upload CSV & verify safe table preview
  const csvForm = new FormData();
  csvForm.append('files', new Blob([Buffer.from('Item,Qty\nPoster,3\nFlyer,50')], { type: 'text/csv' }), 'order.csv');
  const csvUp = await fetch(`${baseUrl}/api/public/shops/${dataC.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: csvForm,
  });
  assert.equal(csvUp.status, 201);
  const csvJob = (await csvUp.json()) as { jobId: string };

  const listJobs = await fetch(`${baseUrl}/api/owner/jobs`, {
    headers: { Authorization: `Bearer ${freshToken}` },
  });
  const listJson = (await listJobs.json()) as {
    jobs: Array<{ id: string; files: Array<{ id: string }> }>;
  };
  const csvFileId = listJson.jobs[0].files[0].id;

  const docPrev = await fetch(`${baseUrl}/api/owner/files/${csvFileId}/document-preview`, {
    headers: { Authorization: `Bearer ${freshToken}` },
  });
  assert.equal(docPrev.status, 200);
  const docJson = (await docPrev.json()) as {
    preview: { mode: string; tables: Array<{ rows: string[][] }> };
  };
  assert.equal(docJson.preview.mode, 'table');
  assert.equal(docJson.preview.tables[0].rows[1][0], 'Poster');

  // 4. Pair Local Print Agent & simulate agent completion report -> auto-purge
  const pairRes = await fetch(`${baseUrl}/api/shop/printers/pair`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${freshToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ printerName: 'Counter LaserJet' }),
  });
  assert.equal(pairRes.status, 201);
  const pairJson = (await pairRes.json()) as { printerId: string; agentToken: string };
  assert.ok(pairJson.agentToken.startsWith('pqa_'));

  const reportRes = await fetch(`${baseUrl}/api/agent/jobs/${csvJob.jobId}/report`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-printer-id': pairJson.printerId,
      'x-agent-token': pairJson.agentToken,
    },
    body: JSON.stringify({ status: 'completed' }),
  });
  assert.equal(reportRes.status, 200);
  assert.equal((await fs.readdir(testTempDir)).length, 0);

  // 5. Platform Admin limits API + In-memory encrypted processing for small files + subset print
  const adminDenied = await fetch(`${baseUrl}/api/admin/limits`);
  assert.equal(adminDenied.status, 403);

  const adminPatch = await fetch(`${baseUrl}/api/admin/limits`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-admin-key': 'test-platform-admin-secret',
    },
    body: JSON.stringify({ maxZipDepth: 3, maxZipExtractMb: 60 }),
  });
  assert.equal(adminPatch.status, 200);
  const adminJson = (await adminPatch.json()) as { limits: { maxZipDepth: number } };
  assert.equal(adminJson.limits.maxZipDepth, 3);

  config.inMemoryThresholdBytes = 512 * 1024;
  const memForm = new FormData();
  memForm.append('files', new Blob([Buffer.from('In-memory encrypted print')], { type: 'text/plain' }), 'a.txt');
  memForm.append('files', new Blob([Buffer.from('Second file')], { type: 'text/plain' }), 'b.txt');
  const memUp = await fetch(`${baseUrl}/api/public/shops/${dataC.shop.shopSlug}/jobs`, {
    method: 'POST',
    body: memForm,
  });
  assert.equal(memUp.status, 201);
  const memJob = (await memUp.json()) as { jobId: string };
  // Zero files touched disk
  assert.equal((await fs.readdir(testTempDir)).length, 0);

  const memJobs = await fetch(`${baseUrl}/api/owner/jobs`, {
    headers: { Authorization: `Bearer ${freshToken}` },
  });
  const memJobsJson = (await memJobs.json()) as {
    jobs: Array<{ id: string; files: Array<{ id: string }> }>;
  };
  const targetJob = memJobsJson.jobs.find((j) => j.id === memJob.jobId)!;
  const singleBundle = await fetch(`${baseUrl}/api/owner/jobs/${memJob.jobId}/print-bundle`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${freshToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileIds: [targetJob.files[0].id] }),
  });
  assert.equal(singleBundle.status, 200);
  const singlePdf = await PDFDocument.load(Buffer.from(await singleBundle.arrayBuffer()));
  assert.equal(singlePdf.getPageCount(), 1);
});
