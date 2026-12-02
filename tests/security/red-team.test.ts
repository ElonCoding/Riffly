import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RifflyDashboardServer } from '../../src/dashboard/server.js';
import type { GuildPlayerManager } from '../../src/player/guild-player.js';
import type { IGuildRepository } from '../../src/database/types.js';
import { GeminiAiProvider } from '../../src/modules/ai/service.js';

describe('Red-Team Security Hardening', () => {
  describe('Dashboard Server Security', () => {
    let server: RifflyDashboardServer;
    let port: number;
    const SECRET_TOKEN = 'riffly-redteam-secret-token-2026';

    const mockGuildRepo: IGuildRepository = {
      getSettings: vi.fn().mockResolvedValue({ guildId: '123456789012345678', prefix: '!', locale: 'en' }),
      saveSettings: vi.fn().mockResolvedValue({ guildId: '123456789012345678', prefix: '?', locale: 'en' }),
      getModuleConfig: vi.fn().mockResolvedValue(null),
      setModuleEnabled: vi.fn(),
      updateModuleSettings: vi.fn(),
    };

    const mockPlayerManager = {
      getState: vi.fn().mockImplementation(() => {
        throw new Error('SENSITIVE_DB_CONNECTION_STRING_LEAK');
      }),
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn().mockResolvedValue(undefined),
      skip: vi.fn().mockResolvedValue(true),
      stop: vi.fn().mockResolvedValue(undefined),
      seek: vi.fn().mockResolvedValue(undefined),
      setVolume: vi.fn().mockResolvedValue(undefined),
    } as unknown as GuildPlayerManager;

    beforeAll(async () => {
      server = new RifflyDashboardServer({
        apiToken: SECRET_TOKEN,
        allowedOrigin: 'https://dashboard.riffly.example',
        rateLimitMaxRequests: 20,
        rateLimitWindowMs: 60_000,
        guildRepository: mockGuildRepo,
        playerManager: mockPlayerManager,
      });
      port = await server.start(0);
    });

    afterAll(async () => {
      await server.stop();
    });

    it('sets defensive security headers on responses', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('access-control-allow-origin')).toBe('https://dashboard.riffly.example');
    });

    it('rejects unauthenticated requests to protected API routes with 401', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/guilds`);
      expect(res.status).toBe(401);

      const badTokenRes = await fetch(`http://127.0.0.1:${port}/api/guilds`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      expect(badTokenRes.status).toBe(401);

      const sameLenBad = await fetch(`http://127.0.0.1:${port}/api/guilds`, {
        headers: { Authorization: `Bearer ${'x'.repeat(SECRET_TOKEN.length)}` },
      });
      expect(sameLenBad.status).toBe(401);
    });

    it('allows authenticated requests with valid Bearer token', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/guilds`, {
        headers: { Authorization: `Bearer ${SECRET_TOKEN}` },
      });
      expect(res.status).toBe(200);
    });

    it('rejects oversized JSON payloads with 413', async () => {
      const hugePayload = JSON.stringify({ prefix: '!', padding: 'a'.repeat(80 * 1024) });
      const res = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/settings`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${SECRET_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: hugePayload,
      });
      expect(res.status).toBe(413);
    });

    it('rejects invalid guildId, prefix, locale, volume, and positionMs inputs', async () => {
      const headers = {
        Authorization: `Bearer ${SECRET_TOKEN}`,
        'Content-Type': 'application/json',
      };

      const badGuild = await fetch(`http://127.0.0.1:${port}/api/guilds/bad$guild!id/settings`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ prefix: '!' }),
      });
      expect(badGuild.status).toBe(400);

      const badPrefix = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/settings`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ prefix: '!\nrm -rf' }),
      });
      expect(badPrefix.status).toBe(400);

      const badLocale = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/settings`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ locale: '../../../etc' }),
      });
      expect(badLocale.status).toBe(400);

      const badVol = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/music/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'volume', volume: 9999 }),
      });
      expect(badVol.status).toBe(400);

      const badSeek = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/music/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'seek', positionMs: -100 }),
      });
      expect(badSeek.status).toBe(400);
    });

    it('sanitizes internal 500 errors without leaking sensitive details', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/guilds/123456789012345678/music`, {
        headers: { Authorization: `Bearer ${SECRET_TOKEN}` },
      });
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: string; message?: string };
      expect(body.error).toBe('Internal Server Error');
      expect(JSON.stringify(body)).not.toContain('SENSITIVE_DB_CONNECTION_STRING_LEAK');
    });

    it('enforces per-IP rate limiting with 429', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 20; i++) {
        const res = await fetch(`http://127.0.0.1:${port}/api/status`);
        statuses.push(res.status);
      }
      expect(statuses).toContain(429);
    });
  });

  describe('AI Provider Security', () => {
    it('sends Gemini API key in x-goog-api-key header rather than URL query string', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello' }] } }] }),
          { status: 200 },
        ),
      );

      const provider = new GeminiAiProvider('AIza-test-secret-key');
      const reply = await provider.generateResponse('Hello');
      expect(reply).toBe('Hello');

      const [calledUrl, init] = fetchSpy.mock.calls[0]!;
      const urlStr = typeof calledUrl === 'string' ? calledUrl : (calledUrl as URL).toString();
      expect(urlStr).not.toContain('AIza-test-secret-key');
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        'AIza-test-secret-key',
      );

      fetchSpy.mockRestore();
    });
  });
});
