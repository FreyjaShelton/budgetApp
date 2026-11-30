import { handleAuth, type AuthEnv } from './auth';

/** Only /api/* reaches this Worker (see wrangler.jsonc); everything else is served as static files. */
export default {
  fetch(request: Request, env: AuthEnv): Promise<Response> {
    return handleAuth(request, env);
  },
};
