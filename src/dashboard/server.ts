import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { DashboardServerOptions } from './types.js';
import { getDashboardHtml } from './portal.js';
import { getApiDocsHtml, openApiSpec } from './openapi.js';

function serializeWithBigInt(data: unknown): string {
  return JSON.stringify(data, (_key, value) => {
    if (typeof value === 'bigint') {
      return value.toString();
    }
    return value as unknown;
  });
}

/**
 * REST API and Dashboard backend service for Riffly.
 */
export class RifflyDashboardServer {
  private server: Server | null = null;
  private readonly options: DashboardServerOptions;
  private readonly rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

  constructor(options: DashboardServerOptions = {}) {
    this.options = options;
  }

  /**
   * Starts the HTTP dashboard server.
   */
  public start(port = this.options.port ?? 3000): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = createServer((req, res) => {
        void this.handleRequest(req, res);
      });

      this.server.on('error', reject);

      this.server.listen(port, this.options.host ?? '0.0.0.0', () => {
        const address = this.server?.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        resolve(actualPort);
      });
    });
  }

  /**
   * Stops the HTTP dashboard server.
   */
  public stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close(() => {
        this.server = null;
        resolve();
      });
    });
  }

  /**
   * Handles incoming HTTP requests and dispatches to appropriate route handlers.
   */
  public async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const allowedOrigin =
      this.options.allowedOrigin ?? process.env.DASHBOARD_ALLOWED_ORIGIN ?? '*';

    // Security & CORS headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let url: URL;
    try {
      const hostHeader = typeof req.headers.host === 'string' && /^[\w.:-]+$/.test(req.headers.host)
        ? req.headers.host
        : 'localhost';
      url = new URL(req.url ?? '/', `http://${hostHeader}`);
    } catch {
      this.sendJson(res, 400, { error: 'Malformed request URL.' });
      return;
    }
    const path = url.pathname;
    const method = req.method ?? 'GET';

    // Rate limiting on /api/* endpoints
    if (path.startsWith('/api/') && !this.checkRateLimit(req, res)) {
      return;
    }

    // Bearer token authentication for protected /api/* routes when configured
    const configuredToken = (this.options.apiToken ?? process.env.DASHBOARD_API_TOKEN ?? '').trim();
    const isPublicRoute =
      path === '/' ||
      path === '/health' ||
      path === '/dashboard' ||
      path === '/api/status' ||
      path === '/api/docs' ||
      path === '/api/openapi.json';

    if (configuredToken.length > 0 && path.startsWith('/api/') && !isPublicRoute) {
      if (!this.isAuthorized(req, configuredToken)) {
        this.sendJson(res, 401, { error: 'Unauthorized: valid Bearer token required.' });
        return;
      }
    }

    try {
      // Interactive Web Portal UI
      if (
        method === 'GET' &&
        (path === '/dashboard' || (path === '/' && req.headers.accept?.includes('text/html')))
      ) {
        const html = getDashboardHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
        });
        res.end(html);
        return;
      }

      // API Documentation
      if (method === 'GET' && path === '/api/docs') {
        const html = getApiDocsHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && path === '/api/openapi.json') {
        this.sendJson(res, 200, openApiSpec);
        return;
      }

      // Health check endpoint for host platforms (Render, Railway, Fly.io, etc.)
      if (method === 'GET' && (path === '/health' || path === '/')) {
        const mem = process.memoryUsage();
        this.sendJson(res, 200, {
          status: 'healthy',
          service: 'riffly',
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round(mem.rss / 1024 / 1024),
          audioEngine: this.options.playerManager ? 'ready' : 'unattached',
        });
        return;
      }

      // 1. GET /api/status
      if (method === 'GET' && path === '/api/status') {
        const client = this.options.client;
        const uptime = process.uptime();
        const ping = client?.ws?.ping ?? 0;
        const guildsCount = client?.guilds?.cache?.size ?? 0;
        const usersCount = client?.users?.cache?.size ?? 0;

        this.sendJson(res, 200, {
          name: 'Riffly',
          version: '1.0.0',
          online: true,
          uptimeSeconds: Math.floor(uptime),
          pingMs: Math.max(0, ping),
          guildsCount,
          usersCount,
        });
        return;
      }

      // 2. GET /api/guilds
      if (method === 'GET' && path === '/api/guilds') {
        const client = this.options.client;
        const guilds =
          client?.guilds?.cache.map((g) => ({
            id: g.id,
            name: g.name,
            icon: g.iconURL(),
            memberCount: g.memberCount,
          })) ?? [];

        this.sendJson(res, 200, { guilds });
        return;
      }

      // Match routes: /api/guilds/:guildId/*
      const guildMatch = path.match(/^\/api\/guilds\/([^/]+)(.*)$/);
      if (guildMatch) {
        const guildId = guildMatch[1] ?? '';
        const subPath = guildMatch[2] ?? '';

        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(guildId)) {
          this.sendJson(res, 400, { error: 'Invalid guild identifier.' });
          return;
        }

        // 3. GET /api/guilds/:guildId
        if (method === 'GET' && subPath === '') {
          const client = this.options.client;
          const guild = client?.guilds?.cache.get(guildId);
          if (!guild) {
            this.sendJson(res, 404, { error: 'Guild not found or bot is not a member.' });
            return;
          }

          this.sendJson(res, 200, {
            id: guild.id,
            name: guild.name,
            icon: guild.iconURL(),
            ownerId: guild.ownerId,
            memberCount: guild.memberCount,
            channelCount: guild.channels.cache.size,
          });
          return;
        }

        // 4. GET /api/guilds/:guildId/settings
        if (method === 'GET' && subPath === '/settings') {
          const settings = await this.options.guildRepository?.getSettings(guildId);
          this.sendJson(res, 200, { settings: settings ?? { guildId, prefix: '!', locale: 'en' } });
          return;
        }

        // 5. PATCH /api/guilds/:guildId/settings
        if (method === 'PATCH' && subPath === '/settings') {
          const body = await this.readJsonBody(req);
          if (body && typeof body === 'object') {
            const prefix = typeof body.prefix === 'string' ? body.prefix.trim() : undefined;
            const locale = typeof body.locale === 'string' ? body.locale.trim() : undefined;

            // eslint-disable-next-line no-control-regex
            if (prefix !== undefined && (prefix.length === 0 || prefix.length > 10 || /[\u0000-\u001F\u007F]/.test(prefix))) {
              this.sendJson(res, 400, { error: 'Invalid prefix: must be 1-10 printable characters.' });
              return;
            }
            if (locale !== undefined && !/^[a-zA-Z0-9_-]{2,10}$/.test(locale)) {
              this.sendJson(res, 400, { error: 'Invalid locale format.' });
              return;
            }

            const updated = await this.options.guildRepository?.saveSettings(guildId, {
              ...(prefix !== undefined ? { prefix } : {}),
              ...(locale !== undefined ? { locale } : {}),
            });
            this.sendJson(res, 200, { success: true, settings: updated });
            return;
          }
          this.sendJson(res, 400, { error: 'Invalid settings payload.' });
          return;
        }

        // 6. GET /api/guilds/:guildId/music
        if (method === 'GET' && subPath === '/music') {
          const playerManager = this.options.playerManager;
          if (!playerManager) {
            this.sendJson(res, 503, { error: 'Music subsystem unavailable.' });
            return;
          }

          const status = playerManager.getState(guildId);

          this.sendJson(res, 200, {
            guildId,
            engineState: status.engineState,
            isPlaying: status.engineState === 'playing',
            isPaused: status.engineState === 'paused',
            volume: status.volume,
            loopMode: status.loopMode,
            currentTrack: status.current,
            queue: status.upcoming,
            position: status.position,
          });
          return;
        }

        // 7. POST /api/guilds/:guildId/music/control
        if (method === 'POST' && subPath === '/music/control') {
          const playerManager = this.options.playerManager;
          if (!playerManager) {
            this.sendJson(res, 503, { error: 'Music subsystem unavailable.' });
            return;
          }

          const body = await this.readJsonBody(req);
          const action = typeof body?.action === 'string' ? body.action : '';

          switch (action) {
            case 'pause':
              await playerManager.pause(guildId);
              break;
            case 'resume':
              await playerManager.resume(guildId);
              break;
            case 'skip':
              await playerManager.skip(guildId);
              break;
            case 'stop':
              await playerManager.stop(guildId);
              break;
            case 'seek':
              if (
                !body ||
                typeof body.positionMs !== 'number' ||
                !Number.isFinite(body.positionMs) ||
                body.positionMs < 0 ||
                body.positionMs > 86_400_000
              ) {
                this.sendJson(res, 400, { error: 'Invalid positionMs: must be between 0 and 86400000.' });
                return;
              }
              await playerManager.seek(guildId, Math.floor(body.positionMs));
              break;
            case 'volume':
              if (
                !body ||
                typeof body.volume !== 'number' ||
                !Number.isFinite(body.volume) ||
                body.volume < 0 ||
                body.volume > 200
              ) {
                this.sendJson(res, 400, { error: 'Invalid volume: must be between 0 and 200.' });
                return;
              }
              await playerManager.setVolume(guildId, Math.round(body.volume));
              break;
            default:
              this.sendJson(res, 400, { error: `Unknown music action: "${action}"` });
              return;
          }

          this.sendJson(res, 200, { success: true, action });
          return;
        }

        // 8. GET /api/guilds/:guildId/moderation/cases
        if (method === 'GET' && subPath === '/moderation/cases') {
          const cases = (await this.options.moderationRepository?.getGuildCases(guildId, 50)) ?? [];
          this.sendJson(res, 200, { cases });
          return;
        }

        // 9. GET /api/guilds/:guildId/leaderboard
        if (method === 'GET' && subPath === '/leaderboard') {
          const leaderboard =
            (await this.options.levelRepository?.getLeaderboard(guildId, 20)) ?? [];
          this.sendJson(res, 200, { leaderboard });
          return;
        }

        // 10. GET /api/guilds/:guildId/economy
        if (method === 'GET' && subPath === '/economy') {
          const economyLeaders =
            (await this.options.economyRepository?.getLeaderboard(guildId, 20)) ?? [];
          this.sendJson(res, 200, { leaderboard: economyLeaders });
          return;
        }

        // 11. GET /api/guilds/:guildId/giveaways
        if (method === 'GET' && subPath === '/giveaways') {
          const giveaways =
            (await this.options.giveawayRepository?.getActiveGiveaways(guildId)) ?? [];
          this.sendJson(res, 200, { giveaways });
          return;
        }
      }

      // Default: Not Found
      this.sendJson(res, 404, { error: 'Route not found.' });
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError) {
        this.sendJson(res, 413, { error: 'Payload too large.' });
        return;
      }
      console.error('[Dashboard] Unhandled request error:', err instanceof Error ? err.message : err);
      this.sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }

  private checkRateLimit(req: IncomingMessage, res: ServerResponse): boolean {
    const maxRequests = this.options.rateLimitMaxRequests ?? 120;
    const windowMs = this.options.rateLimitWindowMs ?? 60_000;
    const ip = req.socket?.remoteAddress ?? 'unknown';
    const now = Date.now();

    if (this.rateLimitBuckets.size > 2000) {
      for (const [key, bucket] of this.rateLimitBuckets) {
        if (bucket.resetAt <= now) {
          this.rateLimitBuckets.delete(key);
        }
      }
      if (this.rateLimitBuckets.size > 2000) {
        this.rateLimitBuckets.clear();
      }
    }

    const existing = this.rateLimitBuckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      this.rateLimitBuckets.set(ip, { count: 1, resetAt: now + windowMs });
      return true;
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      this.sendJson(res, 429, { error: 'Too many requests. Please slow down.' });
      return false;
    }
    return true;
  }

  private isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return false;
    }
    const provided = Buffer.from(authHeader.slice(7).trim(), 'utf8');
    const expected = Buffer.from(expectedToken, 'utf8');
    if (provided.length !== expected.length || provided.length === 0) {
      return false;
    }
    return timingSafeEqual(provided, expected);
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    const payload = serializeWithBigInt(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown> | null> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      req.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          settled = true;
          req.resume();
          reject(new PayloadTooLargeError());
          return;
        }
        chunks.push(buf);
      });

      req.on('error', () => {
        if (settled) return;
        settled = true;
        resolve(null);
      });

      req.on('end', () => {
        if (settled) return;
        settled = true;
        if (chunks.length === 0) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            resolve(parsed as Record<string, unknown>);
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      });
    });
  }
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload too large');
    this.name = 'PayloadTooLargeError';
  }
}
