import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleAuth, type AuthEnv } from './worker/auth';

/** Serves the Worker's /api/auth endpoints during `npm run dev`, with secrets read from .env. */
function devAuth(): Plugin {
  return {
    name: 'dev-auth',
    configureServer(server) {
      const vars = loadEnv(server.config.mode, server.config.envDir || server.config.root, '');
      const env: AuthEnv = {
        GOOGLE_CLIENT_ID: vars.VITE_GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: vars.GOOGLE_CLIENT_SECRET,
        COOKIE_SECRET: vars.COOKIE_SECRET,
      };
      server.middlewares.use(async (req: any, res: any, next: (e?: unknown) => void) => {
        if (!req.url?.startsWith('/api/')) return next();
        try {
          const chunks: any[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
          const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
          const request = new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method,
            headers,
            body: hasBody ? await new Blob(chunks).arrayBuffer() : undefined,
          });
          const response = await handleAuth(request, env);
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(await response.text());
        } catch (e) {
          next(e);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devAuth()],
  base: './',
  test: { environment: 'node' },
} as any);
