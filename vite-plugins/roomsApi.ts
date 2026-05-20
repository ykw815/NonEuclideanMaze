import type { Plugin } from 'vite';
import { promises as fs } from 'node:fs';
import { resolve, join } from 'node:path';

// Dev-only middleware that lets the editor read/write room JSON files
// directly to a given directory. Not bundled for production. Mount once
// per (route, dir) pair — e.g., one for 2D rooms, one for 3D rooms.

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function roomsApiPlugin(route: string, roomsDir: string): Plugin {
  const dir = resolve(roomsDir);
  const basePath = route.startsWith('/') ? route : `/${route}`;
  const listRe = new RegExp(`^${basePath}/?$`);
  const itemRe = new RegExp(`^${basePath}/([^/?#]+)`);

  async function ensureDir(): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
  }

  function pathFor(id: string): string {
    return join(dir, `${id}.json`);
  }

  function isValidId(id: string): boolean {
    return ID_PATTERN.test(id);
  }

  async function readJsonBody(req: import('node:http').IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text.length === 0 ? null : JSON.parse(text);
  }

  return {
    name: `rooms-api(${basePath})`,
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';
        // Only handle this exact route or sub-paths of it — don't swallow
        // sibling routes like /api/rooms3d when basePath is /api/rooms.
        if (url !== basePath && !url.startsWith(basePath + '/')) return next();

        try {
          await ensureDir();
          res.setHeader('Content-Type', 'application/json');

          // List
          if (listRe.test(url)) {
            if (req.method === 'GET') {
              const files = await fs.readdir(dir);
              const ids = files
                .filter((f) => f.endsWith('.json'))
                .map((f) => f.slice(0, -5))
                .sort();
              res.statusCode = 200;
              res.end(JSON.stringify({ ids }));
              return;
            }
            res.statusCode = 405;
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
          }

          // Item
          const idMatch = url.match(itemRe);
          if (idMatch) {
            const id = decodeURIComponent(idMatch[1]!);
            if (!isValidId(id)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Invalid room id' }));
              return;
            }
            const filePath = pathFor(id);

            if (req.method === 'GET') {
              try {
                const text = await fs.readFile(filePath, 'utf8');
                res.statusCode = 200;
                res.end(text);
              } catch (e: unknown) {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'Not found' }));
              }
              return;
            }

            if (req.method === 'PUT') {
              const body = await readJsonBody(req);
              if (!body || typeof body !== 'object' || (body as { id?: unknown }).id !== id) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: 'Body id must match URL id' }));
                return;
              }
              await fs.writeFile(filePath, JSON.stringify(body, null, 2) + '\n', 'utf8');
              res.statusCode = 200;
              res.end(JSON.stringify({ ok: true }));
              return;
            }

            if (req.method === 'DELETE') {
              try {
                await fs.unlink(filePath);
                res.statusCode = 200;
                res.end(JSON.stringify({ ok: true }));
              } catch (e: unknown) {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'Not found' }));
              }
              return;
            }

            res.statusCode = 405;
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
          }

          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Not found' }));
        } catch (err) {
          server.config.logger.error(`[rooms-api] ${(err as Error).message}`);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'Internal error' }));
        }
      });
    },
  };
}
