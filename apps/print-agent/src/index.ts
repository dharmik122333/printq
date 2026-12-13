import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import WebSocket from 'ws';

dotenv.config();

const execFileAsync = promisify(execFile);

const API_URL = (process.env.PRINTQ_API_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = (process.env.PRINTQ_WS_URL || API_URL.replace(/^http/, 'ws')).replace(/\/$/, '');
const PRINTER_ID = process.env.PRINTQ_PRINTER_ID || '';
const AGENT_TOKEN = process.env.PRINTQ_AGENT_TOKEN || '';
const TARGET_OS_PRINTER = process.env.PRINTQ_OS_PRINTER || '';
const DRY_RUN = process.env.PRINTQ_DRY_RUN === 'true';

const TEMP_DIR = path.join(os.tmpdir(), 'printq-agent-spool');

async function discoverLocalPrinters(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-Command', 'Get-Printer | Select-Object -ExpandProperty Name'],
        { timeout: 5000 }
      );
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    const { stdout } = await execFileAsync('lpstat', ['-p'], { timeout: 5000 });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.match(/^printer\s+(\S+)/)?.[1] || '')
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function sendPdfToOsPrinter(pdfPath: string): Promise<void> {
  if (DRY_RUN) {
    console.log(`[PrintQ Agent] DRY RUN enabled — verified PDF ready at ${pdfPath}`);
    return;
  }

  if (process.platform === 'win32') {
    const customCmd = process.env.PRINTQ_WIN_PDF_CMD;
    if (customCmd) {
      await execFileAsync(customCmd, ['-print-to-default', '-silent', pdfPath], { timeout: 30000 });
      return;
    }
    // Windows shell print verb (uses default PDF handler; falls back cleanly if none configured)
    await execFileAsync(
      'powershell',
      ['-NoProfile', '-Command', `Start-Process -FilePath "${pdfPath}" -Verb Print -PassThru | Out-Null`],
      { timeout: 20000 }
    );
    return;
  }

  const args = TARGET_OS_PRINTER ? ['-d', TARGET_OS_PRINTER, pdfPath] : [pdfPath];
  await execFileAsync('lp', args, { timeout: 30000 });
}

async function handleDispatch(
  ws: WebSocket,
  msg: { jobId: string; dispatchToken: string; printerName?: string }
) {
  await fs.mkdir(TEMP_DIR, { recursive: true, mode: 0o700 });
  const localPdfPath = path.join(TEMP_DIR, `job-${msg.jobId}-${Date.now()}.pdf`);

  try {
    console.log(`[PrintQ Agent] Downloading print bundle for job ${msg.jobId}...`);
    const res = await fetch(`${API_URL}/api/agent/jobs/${msg.jobId}/bundle`, {
      headers: {
        'x-dispatch-token': msg.dispatchToken,
        'x-agent-token': AGENT_TOKEN,
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Bundle download failed (${res.status}): ${errText}`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(localPdfPath, buf, { mode: 0o600 });

    await sendPdfToOsPrinter(localPdfPath);

    await fetch(`${API_URL}/api/agent/jobs/${msg.jobId}/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-printer-id': PRINTER_ID,
        'x-agent-token': AGENT_TOKEN,
      },
      body: JSON.stringify({ status: 'completed' }),
    });

    ws.send(
      JSON.stringify({
        type: 'agent_job_status',
        jobId: msg.jobId,
        status: 'completed',
      })
    );
    console.log(`[PrintQ Agent] Job ${msg.jobId} printed & local temp wiped.`);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Local print error';
    console.error(`[PrintQ Agent] Job ${msg.jobId} failed:`, errorMessage);
    await fetch(`${API_URL}/api/agent/jobs/${msg.jobId}/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-printer-id': PRINTER_ID,
        'x-agent-token': AGENT_TOKEN,
      },
      body: JSON.stringify({ status: 'failed', errorMessage }),
    }).catch(() => {});

    ws.send(
      JSON.stringify({
        type: 'agent_job_status',
        jobId: msg.jobId,
        status: 'failed',
        errorMessage,
      })
    );
  } finally {
    await fs.unlink(localPdfPath).catch(() => {});
  }
}

async function connect() {
  if (!PRINTER_ID || !AGENT_TOKEN) {
    console.error(
      'Missing PRINTQ_PRINTER_ID or PRINTQ_AGENT_TOKEN. Pair a Local Print Agent in your PrintQ Dashboard -> Printer Settings first.'
    );
    process.exit(1);
  }

  const printers = await discoverLocalPrinters();
  console.log('[PrintQ Agent] Discovered local OS printers:', printers.length ? printers : 'none');

  const url = `${WS_URL}/ws?role=agent&printerId=${encodeURIComponent(PRINTER_ID)}&agentToken=${encodeURIComponent(AGENT_TOKEN)}`;
  const ws = new WebSocket(url);

  let hb: NodeJS.Timeout | null = null;

  ws.on('open', () => {
    console.log(`[PrintQ Agent] Connected securely to ${WS_URL}`);
    hb = setInterval(async () => {
      if (ws.readyState === WebSocket.OPEN) {
        const currentPrinters = await discoverLocalPrinters();
        ws.send(
          JSON.stringify({
            type: 'heartbeat',
            capabilities: {
              directPrint: true,
              osPrinters: currentPrinters,
              platform: process.platform,
              dryRun: DRY_RUN,
            },
          })
        );
      }
    }, 15000);
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        jobId?: string;
        dispatchToken?: string;
        printerName?: string;
      };
      if (msg.type === 'print_dispatch' && msg.jobId && msg.dispatchToken) {
        handleDispatch(ws, {
          jobId: msg.jobId,
          dispatchToken: msg.dispatchToken,
          printerName: msg.printerName,
        });
      }
    } catch {
      // ignore
    }
  });

  ws.on('close', () => {
    if (hb) clearInterval(hb);
    console.log('[PrintQ Agent] Disconnected. Reconnecting in 5s...');
    setTimeout(connect, 5000);
  });

  ws.on('error', (err) => {
    console.error('[PrintQ Agent] Socket error:', err.message);
  });
}

connect();
