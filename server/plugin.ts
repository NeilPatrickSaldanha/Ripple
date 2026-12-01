import type { Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { analyzeWithOpenAI, hasOpenAI, OPENAI_MODEL, pingOpenAI } from './openai.ts';

const ROOT = process.cwd();
// Load OPENAI_API_KEY etc. from .env into the server process only (never exposed to the client bundle).
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env: local rule engine only */ }
let llmCheck: { ok: boolean; model?: string; latencyMs?: number; error?: string; at: string } | null = null;
const DIRS = { data: path.join(ROOT, 'data'), output: path.join(ROOT, 'output'), outbox: path.join(ROOT, 'outbox'), imports: path.join(ROOT, 'imports') };
Object.values(DIRS).forEach(d => fs.mkdirSync(d, { recursive: true }));
const STATE = path.join(DIRS.data, 'state.json');

const body = (req: IncomingMessage) => new Promise<any>((res, rej) => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 5e6) req.destroy(); });
  req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch (e) { rej(e); } }); req.on('error', rej);
});
const json = (res: ServerResponse, code: number, data: unknown) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
const safeName = (n: string) => path.basename(String(n)).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file.txt';

export function rippleApi(): Plugin {
  return {
    name: 'ripple-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://x');
        try {
          if (url.pathname === '/api/state' && req.method === 'GET') {
            return json(res, 200, fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null);
          }
          if (url.pathname === '/api/state' && req.method === 'PUT') {
            const s = await body(req); fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); return json(res, 200, { ok: true });
          }
          if (url.pathname === '/api/files' && req.method === 'POST') {
            const { dir, name, content } = await body(req);
            if (dir !== 'output' && dir !== 'outbox') return json(res, 400, { ok: false, error: 'bad dir' });
            const n = safeName(name); fs.writeFileSync(path.join(DIRS[dir as 'output'], n), String(content));
            return json(res, 200, { ok: true, path: `${dir}/${n}`, url: `/files/${dir}/${encodeURIComponent(n)}` });
          }
          if (url.pathname.startsWith('/files/')) {
            const [, , dir, name] = url.pathname.split('/');
            if (dir !== 'output' && dir !== 'outbox') return next();
            const p = path.join(DIRS[dir as 'output'], safeName(decodeURIComponent(name)));
            if (!fs.existsSync(p)) { res.statusCode = 404; return res.end('not found'); }
            res.setHeader('Content-Disposition', `attachment; filename="${path.basename(p)}"`);
            res.setHeader('Content-Type', p.endsWith('.ics') ? 'text/calendar' : 'text/markdown; charset=utf-8');
            return res.end(fs.readFileSync(p));
          }
          if (url.pathname === '/api/imports') {
            const files = fs.readdirSync(DIRS.imports).filter(f => /\.(txt|md|json)$/i.test(f)).sort().map(f => {
              const raw = fs.readFileSync(path.join(DIRS.imports, f), 'utf8').slice(0, 50000);
              let text = raw; let meta: Record<string, unknown> = {};
              if (f.endsWith('.json')) { try { const j = JSON.parse(raw); text = j.transcript ?? j.text ?? j.content ?? raw; meta = { title: j.title, source: j.source, meetingId: j.meetingId, start: j.start, shareLink: j.shareLink, importedAt: j.importedAt }; } catch { /* keep raw */ } }
              return { name: f, text, mtime: fs.statSync(path.join(DIRS.imports, f)).mtime.toISOString(), ...meta };
            });
            return json(res, 200, files);
          }
          if (url.pathname === '/api/capabilities') {
            return json(res, 200, { llm: hasOpenAI(), provider: hasOpenAI() ? 'OpenAI' : null, model: hasOpenAI() ? OPENAI_MODEL() : null, llmCheck, wisprBridge: 'imports-folder', importsDir: DIRS.imports });
          }
          if (url.pathname === '/api/llm-check') {
            if (!hasOpenAI()) return json(res, 200, (llmCheck = { ok: false, error: 'OPENAI_API_KEY not set', at: new Date().toISOString() }));
            try { llmCheck = { ...(await pingOpenAI()), at: new Date().toISOString() }; } catch (e: any) { llmCheck = { ok: false, error: String(e?.message ?? e).slice(0, 200), at: new Date().toISOString() }; }
            return json(res, 200, llmCheck);
          }
          if (url.pathname === '/api/extract' && req.method === 'POST') {
            if (!hasOpenAI()) return json(res, 400, { error: 'No OPENAI_API_KEY configured' });
            const { transcript, year, memory } = await body(req);
            try { return json(res, 200, await analyzeWithOpenAI(String(transcript), Number(year) || new Date().getFullYear(), Array.isArray(memory) ? memory : [])); }
            catch (e: any) { return json(res, 502, { error: String(e?.message ?? e).slice(0, 300) }); }
          }
        } catch (e: any) {
          return json(res, 500, { error: String(e?.message ?? e) });
        }
        next();
      });
    },
  };
}
