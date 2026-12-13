import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { sha256Hex } from '../utils/crypto.js';

interface OwnerSocket extends WebSocket {
  kind: 'owner';
  shopId: string;
}

interface CustomerSocket extends WebSocket {
  kind: 'customer';
  jobId: string;
}

interface AgentSocket extends WebSocket {
  kind: 'agent';
  shopId: string;
  printerId: string;
}

type TrackedSocket = OwnerSocket | CustomerSocket | AgentSocket;

const shopSubscribers = new Map<string, Set<OwnerSocket>>();
const jobSubscribers = new Map<string, Set<CustomerSocket>>();
const agentConnections = new Map<string, AgentSocket>(); // key: printerId

export function attachWebSocketServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', async (rawWs, req) => {
    let tracked: TrackedSocket | null = null;
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const role = url.searchParams.get('role');

      if (role === 'owner') {
        const token = url.searchParams.get('token') || extractCookieToken(req.headers.cookie);
        if (!token) {
          rawWs.close(4001, 'Unauthorized');
          return;
        }
        const payload = jwt.verify(token, config.jwtSecret) as { userId: string; shopId: string };
        const ownerWs = rawWs as OwnerSocket;
        ownerWs.kind = 'owner';
        ownerWs.shopId = payload.shopId;
        tracked = ownerWs;
        if (!shopSubscribers.has(payload.shopId)) {
          shopSubscribers.set(payload.shopId, new Set());
        }
        shopSubscribers.get(payload.shopId)!.add(ownerWs);
        ownerWs.send(JSON.stringify({ type: 'connected', role: 'owner', shopId: payload.shopId }));
      } else if (role === 'customer') {
        const jobId = url.searchParams.get('jobId');
        const accessToken = url.searchParams.get('token');
        if (!jobId || !accessToken) {
          rawWs.close(4001, 'Missing job credentials');
          return;
        }
        const res = await query<{ id: string }>(
          `SELECT id FROM print_jobs WHERE id = $1 AND access_token_hash = $2`,
          [jobId, sha256Hex(accessToken)]
        );
        if (res.rowCount === 0) {
          rawWs.close(4003, 'Forbidden');
          return;
        }
        const custWs = rawWs as CustomerSocket;
        custWs.kind = 'customer';
        custWs.jobId = jobId;
        tracked = custWs;
        if (!jobSubscribers.has(jobId)) {
          jobSubscribers.set(jobId, new Set());
        }
        jobSubscribers.get(jobId)!.add(custWs);
        custWs.send(JSON.stringify({ type: 'connected', role: 'customer', jobId }));
      } else if (role === 'agent') {
        const printerId = url.searchParams.get('printerId');
        const agentToken = url.searchParams.get('agentToken');
        if (!printerId || !agentToken) {
          rawWs.close(4001, 'Missing agent credentials');
          return;
        }
        const res = await query<{ id: string; shop_id: string }>(
          `SELECT id, shop_id FROM printers WHERE id = $1 AND agent_token_hash = $2`,
          [printerId, sha256Hex(agentToken)]
        );
        if (res.rowCount === 0) {
          rawWs.close(4003, 'Invalid agent token');
          return;
        }
        const shopId = res.rows[0].shop_id;
        const agentWs = rawWs as AgentSocket;
        agentWs.kind = 'agent';
        agentWs.shopId = shopId;
        agentWs.printerId = printerId;
        tracked = agentWs;
        agentConnections.set(printerId, agentWs);

        await query(
          `UPDATE printers SET connection_status = 'online', last_seen_at = NOW() WHERE id = $1`,
          [printerId]
        );
        broadcastToShop(shopId, { type: 'printer_status', printerId, status: 'online' });
        agentWs.send(JSON.stringify({ type: 'connected', role: 'agent', printerId, shopId }));

        agentWs.on('message', async (raw) => {
          try {
            const msg = JSON.parse(raw.toString()) as {
              type: string;
              jobId?: string;
              status?: string;
              errorMessage?: string;
              capabilities?: Record<string, unknown>;
            };
            if (msg.type === 'heartbeat') {
              await query(
                `UPDATE printers SET last_seen_at = NOW(), capabilities_json = COALESCE($2::jsonb, capabilities_json) WHERE id = $1`,
                [printerId, msg.capabilities ? JSON.stringify(msg.capabilities) : null]
              );
            } else if (msg.type === 'agent_job_status' && msg.jobId && msg.status) {
              broadcastToShop(shopId, {
                type: 'agent_job_status',
                printerId,
                jobId: msg.jobId,
                status: msg.status,
                errorMessage: msg.errorMessage,
              });
            }
          } catch {
            // Ignore malformed messages
          }
        });
      } else {
        rawWs.close(4000, 'Invalid role');
        return;
      }

      rawWs.on('close', async () => {
        if (!tracked) return;
        if (tracked.kind === 'owner') {
          shopSubscribers.get(tracked.shopId)?.delete(tracked);
        } else if (tracked.kind === 'customer') {
          jobSubscribers.get(tracked.jobId)?.delete(tracked);
        } else if (tracked.kind === 'agent') {
          if (agentConnections.get(tracked.printerId) === tracked) {
            agentConnections.delete(tracked.printerId);
            await query(
              `UPDATE printers SET connection_status = 'offline', last_seen_at = NOW() WHERE id = $1`,
              [tracked.printerId]
            ).catch(() => {});
            broadcastToShop(tracked.shopId, {
              type: 'printer_status',
              printerId: tracked.printerId,
              status: 'offline',
            });
          }
        }
      });
    } catch {
      rawWs.close(4002, 'Authentication failed');
    }
  });

  return wss;
}

function extractCookieToken(cookieHeader?: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const [k, ...v] = part.trim().split('=');
    if (k === 'printq_token') {
      return decodeURIComponent(v.join('='));
    }
  }
  return null;
}

export function broadcastToShop(shopId: string, payload: Record<string, unknown>): void {
  const subs = shopSubscribers.get(shopId);
  if (!subs) return;
  const data = JSON.stringify(payload);
  for (const ws of subs) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

export function broadcastToJob(jobId: string, payload: Record<string, unknown>): void {
  const subs = jobSubscribers.get(jobId);
  if (!subs) return;
  const data = JSON.stringify(payload);
  for (const ws of subs) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

export function dispatchToAgent(printerId: string, payload: Record<string, unknown>): boolean {
  const ws = agentConnections.get(printerId);
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  ws.send(JSON.stringify(payload));
  return true;
}

export function isAgentConnected(printerId: string): boolean {
  const ws = agentConnections.get(printerId);
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}
