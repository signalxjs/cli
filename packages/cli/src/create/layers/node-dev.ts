import type { PackageJsonFragment } from '../layer.js';
import { deps } from '../deps.js';

/**
 * Every SSR target develops on the same Node server: `server.mjs` runs
 * Vite in middleware mode with `createDevRequestHandler`. The node target
 * also runs it in production; the others build a platform entry instead
 * and keep Express as a dev-only dependency.
 */
export const NODE_DEV_OVERLAY = 'targets/node';

/**
 * Loads `.env` into `process.env` when the project has one (#113). A flag
 * rather than a dependency: it runs before any module does, so a client
 * constructed at import time in a `*.server.ts` file sees the values. A
 * variable that is already set wins over the file.
 */
export const ENV_FILE_FLAG = '--env-file-if-exists=.env';

/** The development command of every SSR target. */
export const NODE_DEV_COMMAND = `node ${ENV_FILE_FLAG} server.mjs`;

export function nodeDevServer(opts: { production: boolean }): PackageJsonFragment {
    return {
        scripts: { dev: NODE_DEV_COMMAND },
        ...(opts.production
            ? { dependencies: deps('express'), devDependencies: deps('@types/express', 'cross-env') }
            : { devDependencies: deps('express', '@types/express') }),
    };
}
