/**
 * The spec matrix: every combination the generator supports, composed to a
 * virtual tree and snapshotted. Snapshots replace the catalog's core range
 * with `<core>` — only where it pins a CORE package, so an unrelated pin that
 * happens to share the range (`jsr:@std/http@^1.0.0`) stays visible — so
 * `pnpm sync:core` does not churn them; the versions-vs-catalog rule itself
 * lives in versions.test.ts.
 *
 * Beyond the snapshot, each tree is checked for the things that used to rot
 * silently in static templates (#50, #91): no leaked placeholders or
 * conditional markers, a parseable package.json whose scripts only run
 * files the tree ships, and local imports that resolve inside the tree.
 */
import { describe, it, expect } from 'vitest';
import { composeProject } from '../../src/create/compose.js';
import { normalizeSpec, RENDERS, TARGETS, type SpecInput } from '../../src/create/spec.js';
import { SIGX_CORE, SIGX_CORE_PACKAGES } from '../../src/create/versions.js';

const MATRIX: Array<[string, Omit<SpecInput, 'name'>]> = [
    ['spa', { kind: 'spa' }],
    ['spa-tailwind', { kind: 'spa', styling: 'tailwind' }],
    ['spa-daisyui-npm', { kind: 'spa', styling: 'daisyui', pm: 'npm' }],
    ['ssr-node', { kind: 'ssr' }],
    ['ssr-node-tailwind-bun', { kind: 'ssr', styling: 'tailwind', pm: 'bun' }],
    ['ssr-node-daisyui', { kind: 'ssr', styling: 'daisyui' }],
    ['ssr-node-islands', { kind: 'ssr', render: 'islands' }],
    ['ssr-node-resume', { kind: 'ssr', render: 'resume' }],
    ['ssr-cloudflare', { kind: 'ssr', target: 'cloudflare' }],
    ['ssr-cloudflare-resume-tailwind', { kind: 'ssr', target: 'cloudflare', render: 'resume', styling: 'tailwind' }],
    ['ssr-bun-islands', { kind: 'ssr', target: 'bun', render: 'islands', pm: 'bun' }],
    ['ssr-bun-resume', { kind: 'ssr', target: 'bun', render: 'resume' }],
    ['ssr-deno', { kind: 'ssr', target: 'deno', pm: 'deno' }],
    ['ssr-deno-resume', { kind: 'ssr', target: 'deno', render: 'resume' }],
    ['ssr-vercel', { kind: 'ssr', target: 'vercel' }],
    ['ssr-vercel-edge-resume', { kind: 'ssr', target: 'vercel-edge', render: 'resume' }],
    ['ssr-netlify-islands', { kind: 'ssr', target: 'netlify', render: 'islands', pm: 'npm' }],
    ['spa-router-testing', { kind: 'spa', features: ['router', 'testing'] }],
    ['spa-i18n', { kind: 'spa', features: ['i18n'] }],
    ['spa-router-i18n-testing-tailwind', { kind: 'spa', styling: 'tailwind', features: ['router', 'i18n', 'testing'] }],
    ['ssr-node-all-extras', { kind: 'ssr', features: ['router', 'i18n', 'testing', 'server-fn'] }],
    ['ssr-node-server-fn', { kind: 'ssr', features: ['server-fn'] }],
    ['ssr-cloudflare-islands-server-fn', { kind: 'ssr', target: 'cloudflare', render: 'islands', features: ['server-fn'] }],
    ['ssr-node-resume-server-fn-testing', { kind: 'ssr', render: 'resume', features: ['server-fn', 'testing'] }],
    ['ssg', { kind: 'ssg' }],
    ['ssg-testing', { kind: 'ssg', features: ['testing'] }],
    ['ssg-daisyui-yarn', { kind: 'ssg', styling: 'daisyui', pm: 'yarn' }],
    ['terminal', { kind: 'terminal' }],
    ['lynx', { kind: 'lynx' }],
    ['lynx-tailwind', { kind: 'lynx', styling: 'tailwind' }],
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** `"<core package>": "<core range>"` — the shape every generated manifest uses. */
const CORE_DEP = new RegExp(`"(${[...SIGX_CORE_PACKAGES].map(escapeRe).join('|')})": "${escapeRe(SIGX_CORE)}"`, 'g');

function compose(input: Omit<SpecInput, 'name'>) {
    return composeProject(normalizeSpec({ name: 'my-app', ...input }));
}

function text(content: string | Uint8Array): string | null {
    return typeof content === 'string' ? content : null;
}

describe('composeProject', () => {
    describe.each(MATRIX)('%s', (_label, input) => {
        const { tree, layers } = compose(input);
        const files = [...tree.keys()].sort();

        it('matches the snapshot', () => {
            const snapshot = files.map((path) => {
                const content = tree.get(path)!;
                const body = typeof content === 'string'
                    ? content.replace(CORE_DEP, '"$1": "<core>"')
                    : `<binary ${content.byteLength} bytes>`;
                return `==> ${path} <==\n${body}`;
            });
            expect({ layers, files: snapshot }).toMatchSnapshot();
        });

        it('leaks no placeholders or conditional markers', () => {
            for (const path of files) {
                const body = text(tree.get(path)!);
                if (body === null) continue;
                expect(body, path).not.toContain('{{projectName}}');
                expect(body, path).not.toMatch(/@sigx:(if|endif)/);
            }
        });

        it('writes a package.json whose scripts only run shipped files', () => {
            const pkg = JSON.parse(text(tree.get('package.json')!)!);
            expect(pkg.name).toBe('my-app');
            for (const [script, cmd] of Object.entries<string>(pkg.scripts ?? {})) {
                for (const match of cmd.matchAll(/(?:^|\s)node\s+(?:-.*\s)?(\S+\.[cm]?js)/g)) {
                    expect(tree.has(match[1]), `"${script}" runs ${match[1]}, not in tree`).toBe(true);
                }
            }
            for (const section of ['dependencies', 'devDependencies'] as const) {
                for (const [dep, range] of Object.entries<string>(pkg[section] ?? {})) {
                    expect(range, `${section}.${dep}`).toMatch(/^(?:[\^~]?\d|>=\d)/);
                }
            }
        });

        it('uses every name it imports', () => {
            const unused: string[] = [];
            for (const path of files) {
                if (!/\.tsx?$/.test(path)) continue;
                const body = text(tree.get(path)!)!;
                const code = body.replace(/^import .*$/gm, '');
                for (const [, names] of body.matchAll(/^import (?:type )?\{([^}]*)\} from/gm)) {
                    for (const entry of names.split(',')) {
                        const name = entry.trim().split(/\s+/).pop()!; // the local name in `type a as b`
                        if (name && !new RegExp(`\\b${name}\\b`).test(code)) unused.push(`${path}: ${name}`);
                    }
                }
            }
            expect(unused).toEqual([]);
        });

        it('resolves every relative import inside the tree', () => {
            for (const path of files) {
                if (!/\.(tsx?|mjs|mdx)$/.test(path)) continue;
                const body = text(tree.get(path)!)!;
                const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
                for (const m of body.matchAll(/from\s+'(\.[^']*)'|import\s+'(\.[^']*)'|import\(\s*'(\.[^']*)'/g)) {
                    const spec = (m[1] ?? m[2] ?? m[3]).replace(/\.js$/, '');
                    if (spec.startsWith('./dist/')) continue; // build output
                    const target = normalize(dir, spec);
                    const candidates = [target, `${target}.ts`, `${target}.tsx`, `${target}.mdx`, `${target}/index.ts`];
                    expect(candidates.some((c) => tree.has(c)), `${path} imports ${spec}`).toBe(true);
                }
            }
        });
    });

    it('overrides earlier layers with later ones (styling replaces the kind stylesheet)', () => {
        const plain = text(compose({ kind: 'spa' }).tree.get('src/styles.css')!)!;
        const tailwind = text(compose({ kind: 'spa', styling: 'tailwind' }).tree.get('src/styles.css')!)!;
        expect(plain).not.toContain('@import "tailwindcss"');
        expect(tailwind).toContain('@import "tailwindcss"');
    });

    it('applies conditionals from the spec (daisyUI @source only with @sigx/daisyui)', () => {
        const spa = text(compose({ kind: 'spa', styling: 'daisyui' }).tree.get('src/styles.css')!)!;
        const ssg = text(compose({ kind: 'ssg', styling: 'daisyui' }).tree.get('src/styles/global.css')!)!;
        expect(spa).toContain('@source');
        expect(ssg).not.toContain('@source');
    });

    it.each(['none', 'tailwind', 'daisyui'] as const)('styles what ssg renders, on static sites only (%s)', (styling) => {
        const ssg = text(compose({ kind: 'ssg', styling }).tree.get('src/styles/global.css')!)!;
        const spa = text(compose({ kind: 'spa', styling }).tree.get('src/styles.css')!)!;
        expect(ssg).toContain('@import "@sigx/ssg/styles.css";');
        expect(ssg).toContain('.app-main.prose {');
        expect(spa).not.toContain('@sigx/ssg');
        expect(spa).not.toContain('.app-main.prose');
        // An @import after any other rule is ignored by the browser.
        expect(ssg.replace(/\/\*[\s\S]*?\*\//g, '')).toMatch(/^\s*(@import [^;]+;\s*)+(?![\s\S]*@import)/);
    });

    it('does not generate managed files for raw (lynx) overlays', () => {
        const { tree } = compose({ kind: 'lynx' });
        expect(text(tree.get('package.json')!)).toContain('@sigx/lynx');
        expect(tree.has('vite.config.ts')).toBe(false);
        expect(tree.has('README.md')).toBe(true); // shipped by the overlay itself
    });

    it('rejects features that are not available yet', () => {
        expect(() => compose({ kind: 'ssr', features: ['actors'] })).toThrow(/not available yet/);
    });

    it('composes features through the kind overlays\' conditional hooks', () => {
        const plain = compose({ kind: 'spa' }).tree;
        const full = compose({ kind: 'spa', features: ['router', 'i18n', 'testing'] }).tree;
        expect(text(plain.get('src/main.tsx')!)).not.toContain('createAppRouter');
        expect(text(full.get('src/main.tsx')!)).toContain('app.use(createAppRouter());');
        expect(text(full.get('src/main.tsx')!)).toContain('app.use(i18nPlugin());');
        expect(text(full.get('src/App.tsx')!)).toContain('<RouterView />');
        expect(text(full.get('src/App.tsx')!)).not.toContain("import { Counter }");
        expect(text(full.get('src/pages/Home.tsx')!)).toContain("t('greeting')");
        expect(full.has('src/App.test.tsx')).toBe(true);
        expect(text(full.get('vitest.config.ts')!)).toContain("environment: 'happy-dom'");
        const pkg = JSON.parse(text(full.get('package.json')!)!);
        expect(pkg.scripts.test).toBe('vitest run');
        expect(pkg.dependencies['@sigx/router']).toBeDefined();
        expect(pkg.dependencies['@sigx/store']).toBeDefined();
    });

    it('keeps resume\'s sigxServer() call when the server-fn feature re-declares the plugin', () => {
        const vite = text(compose({ kind: 'ssr', render: 'resume', features: ['server-fn'] }).tree.get('vite.config.ts')!)!;
        expect(vite).toContain("sigxServer({ renderBoundaries: '/src/dev-refresh.ts' })");
        expect(vite.match(/sigxServer\(/g)).toHaveLength(1);
        const hydrate = text(compose({ kind: 'ssr', features: ['server-fn'] }).tree.get('vite.config.ts')!)!;
        expect(hydrate).toContain('sigxServer()');
        const server = text(compose({ kind: 'ssr', features: ['server-fn'] }).tree.get('server.mjs')!)!;
        expect(server).toContain('createServerFnHandler');
        expect(server).not.toContain('createBoundaryRefresh');
    });

    it('makes the SSR app factory async only with i18n', () => {
        expect(text(compose({ kind: 'ssr' }).tree.get('src/entry-server.tsx')!)).toContain('export function createApp(url: string)');
        expect(text(compose({ kind: 'ssr', features: ['i18n'] }).tree.get('src/entry-server.tsx')!)).toContain('export async function createApp(url: string)');
    });

    it('wires server functions into every entry only when the build carries a registry', () => {
        const hydrate = text(compose({ kind: 'ssr', target: 'cloudflare' }).tree.get('src/entry.cloudflare.ts')!)!;
        const resume = text(compose({ kind: 'ssr', target: 'cloudflare', render: 'resume' }).tree.get('src/entry.cloudflare.ts')!)!;
        expect(hydrate).not.toContain('matchesServerFn');
        expect(hydrate).toContain("import { createApp } from './entry-server';");
        expect(resume).toContain('matchesServerFn(request, serverFnBase)');
        expect(resume).toContain('renderBoundaries');
        expect(resume).toContain("import { createApp, refreshComponents } from './entry-server';");
        expect(resume).not.toContain("import { createApp } from './entry-server';");

        const node = text(compose({ kind: 'ssr', render: 'resume' }).tree.get('server.mjs')!)!;
        expect(node).toContain('createServerFnHandler');
        expect(node).toContain('createBoundaryRefresh');
        expect(text(compose({ kind: 'ssr' }).tree.get('server.mjs')!)).not.toContain('createServerFnHandler');
    });

    it('renders the adapter into vite.config.ts and the platform config next to it', () => {
        const cf = compose({ kind: 'ssr', target: 'cloudflare' }).tree;
        expect(text(cf.get('vite.config.ts')!)).toContain("adapter: cloudflare()");
        expect(text(cf.get('vite.config.ts')!)).toContain("import { cloudflare } from '@sigx/cloudflare';");
        expect(text(cf.get('wrangler.jsonc')!)).toContain('"main": "dist/server/entry.cloudflare.js"');
        expect(text(cf.get('wrangler.jsonc')!)).toContain('"name": "my-app"');

        const edge = compose({ kind: 'ssr', target: 'vercel-edge' }).tree;
        expect(text(edge.get('vite.config.ts')!)).toContain("adapter: vercel({ runtime: 'edge' })");
        expect(text(compose({ kind: 'ssr', target: 'netlify' }).tree.get('netlify.toml')!)).toContain('publish = "dist/client"');
        expect(text(compose({ kind: 'ssr', target: 'deno' }).tree.get('deno.json')!)).toContain('"start"');
        expect(JSON.parse(text(compose({ kind: 'ssr', target: 'deno' }).tree.get('tsconfig.json')!)!).exclude).toEqual(['src/entry.deno.ts']);
        expect(JSON.parse(text(compose({ kind: 'ssr', target: 'bun' }).tree.get('tsconfig.json')!)!).include).not.toContain('server.bun.ts');
    });

    it('keeps express as a dev-only dependency on non-node targets', () => {
        const pkg = JSON.parse(text(compose({ kind: 'ssr', target: 'cloudflare' }).tree.get('package.json')!)!);
        expect(pkg.dependencies.express).toBeUndefined();
        expect(pkg.devDependencies.express).toBeDefined();
        expect(pkg.scripts.dev).toBe('node --env-file-if-exists=.env server.mjs');
        expect(pkg.scripts.deploy).toBe('wrangler deploy');
    });
});

describe('.env (#113)', () => {
    const FLAG = '--env-file-if-exists=.env';
    const SSR = TARGETS.flatMap((target) => RENDERS.flatMap((render) => [false, true].map((serverFn) => ({ target, render, serverFn }))));

    it.each(SSR)('$target, $render, server functions: $serverFn', ({ target, render, serverFn }) => {
        const { tree } = compose({ kind: 'ssr', target, render, features: serverFn ? ['server-fn'] : [] });
        const pkg = JSON.parse(text(tree.get('package.json')!)!);

        // Every command that starts server.mjs loads the file, in deno.json too.
        const tasks = tree.has('deno.json') ? JSON.parse(text(tree.get('deno.json')!)!).tasks : {};
        const commands = [...Object.values(pkg.scripts), ...Object.values(tasks)] as string[];
        const servers = commands.filter((c) => c.includes('server.mjs'));
        expect(servers).toContain(pkg.scripts.dev);
        for (const command of servers) expect(command).toMatch(/\bnode --env-file-if-exists=\.env .*server\.mjs$/);

        // The other targets keep their platform's own way in production.
        if (target === 'node') expect(pkg.scripts.start).toContain(FLAG);
        else expect(pkg.scripts.start ?? '').not.toContain(FLAG);

        expect(tree.has('.env.example')).toBe(serverFn);
        if (serverFn) expect(Buffer.from(tree.get('.env.example')!).toString()).toMatch(/^EXAMPLE_API_KEY=$/m);
        const readme = text(tree.get('README.md')!)!;
        expect(readme.includes('Copy `.env.example` to `.env`')).toBe(serverFn);
        expect(text(tree.get('.gitignore')!)).toMatch(/^\.env\n\.env\.\*\n!\.env\.example$/m);
    });

    it('stays out of projects without a server', () => {
        for (const kind of ['spa', 'ssg', 'terminal'] as const) {
            const { tree } = compose({ kind });
            expect(tree.has('.env.example')).toBe(false);
            expect(text(tree.get('package.json')!)).not.toContain('--env-file');
        }
    });
});

function normalize(dir: string, spec: string): string {
    const parts = dir ? dir.split('/') : [];
    for (const seg of spec.split('/')) {
        if (seg === '.' || seg === '') continue;
        if (seg === '..') parts.pop();
        else parts.push(seg);
    }
    return parts.join('/');
}

describe('pnpm build allow-list', () => {
    it('emits pnpm-workspace.yaml only for pnpm users of layers that need install scripts', () => {
        expect(compose({ kind: 'ssg' }).tree.get('pnpm-workspace.yaml')).toContain('esbuild: true');
        expect(compose({ kind: 'terminal' }).tree.has('pnpm-workspace.yaml')).toBe(true);
        expect(compose({ kind: 'ssg', pm: 'npm' }).tree.has('pnpm-workspace.yaml')).toBe(false);
        expect(compose({ kind: 'spa' }).tree.has('pnpm-workspace.yaml')).toBe(false);
    });

    it('covers raw (lynx) overlays too — esbuild and sharp need their install scripts', () => {
        const ws = compose({ kind: 'lynx' }).tree.get('pnpm-workspace.yaml');
        expect(ws).toContain('esbuild: true');
        expect(ws).toContain('sharp: true');
        expect(compose({ kind: 'lynx', pm: 'npm' }).tree.has('pnpm-workspace.yaml')).toBe(false);
    });
});

describe('lynx onboarding (signalxjs/cli#128)', () => {
    it('next steps go through the package manager, never a bare `sigx`', () => {
        const { nextSteps } = compose({ kind: 'lynx', pm: 'npm' });
        expect(nextSteps.some((s) => s.startsWith('npx sigx doctor'))).toBe(true);
        expect(nextSteps.some((s) => s.startsWith('npm run run:android'))).toBe(true);
        expect(nextSteps.some((s) => /^sigx\b/.test(s))).toBe(false);
        // Pasteable into cmd.exe: no inline `# …` notes.
        expect(nextSteps.some((s) => s.includes('#'))).toBe(false);
    });

    it.each(['none', 'tailwind', 'daisyui'] as const)('%s template: run scripts, no npm pre-hook on build', (styling) => {
        const pkg = JSON.parse(text(compose({ kind: 'lynx', styling }).tree.get('package.json')!)!);
        expect(pkg.scripts['run:android']).toBe('sigx run:android');
        expect(pkg.scripts['run:ios']).toBe('sigx run:ios');
        expect(pkg.scripts['run:web']).toBe('sigx run:web');
        // `prebuild` would run as a pre-hook of `npm run build` and regenerate
        // the native projects on every JS build.
        expect(pkg.scripts.prebuild).toBeUndefined();
    });

    it.each(['none', 'tailwind', 'daisyui'] as const)('%s template README: current prerequisites and commands', (styling) => {
        const readme = text(compose({ kind: 'lynx', styling }).tree.get('README.md')!)!;
        expect(readme).toContain('Node.js 22+');
        expect(readme).toContain('JDK 17–26');
        expect(readme).toContain('npx sigx doctor');
        expect(readme).not.toContain('Node.js 18');
        expect(readme).not.toContain('sigx-lynx-go');
        expect(readme).not.toContain('signalxjs/core');
    });
});
