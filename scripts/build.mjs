import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  rmSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'dist');
const require = createRequire(import.meta.url);

const VENDOR_REACT_ALIASES = {
  react: resolve(rootDir, 'vendor', 'react-runtime', 'react', 'esm-index-production.js'),
  'react/jsx-runtime': resolve(
    rootDir,
    'vendor',
    'react-runtime',
    'react',
    'esm-jsx-runtime-production.js'
  ),
  'react/jsx-dev-runtime': resolve(
    rootDir,
    'vendor',
    'react-runtime',
    'react',
    'esm-jsx-runtime-production.js'
  ),
  'react-dom': resolve(
    rootDir,
    'vendor',
    'react-runtime',
    'react-dom',
    'esm-index-production.js'
  ),
  'react-dom/client': resolve(
    rootDir,
    'vendor',
    'react-runtime',
    'react-dom',
    'esm-client-production.js'
  )
};

export function findEsbuild() {
  if (process.env.ESBUILD_BINARY_PATH && existsSync(process.env.ESBUILD_BINARY_PATH)) {
    return process.env.ESBUILD_BINARY_PATH;
  }

  const platformPkg = `${process.platform}-${process.arch}`;
  const candidates = [
    process.platform === 'win32'
      ? join(rootDir, 'node_modules', '@esbuild', platformPkg, 'esbuild.exe')
      : join(rootDir, 'node_modules', '@esbuild', platformPkg, 'bin', 'esbuild')
  ];

  if (process.platform !== 'win32') {
    candidates.push(join(rootDir, 'node_modules', '.bin', 'esbuild'));
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    candidates.push(
      join(
        localAppData,
        'Programs',
        'cursor',
        'resources',
        'app',
        'molten',
        'node_modules',
        '@esbuild',
        'win32-x64',
        'esbuild.exe'
      ),
      join(
        localAppData,
        'Programs',
        'cursor',
        '_',
        'resources',
        'app',
        'molten',
        'node_modules',
        '@esbuild',
        'win32-x64',
        'esbuild.exe'
      )
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  const probe = spawnSync('esbuild', ['--version'], { stdio: 'ignore' });
  if (probe.status === 0) {
    return 'esbuild';
  }

  return null;
}

function scanEditorTypeScript(editorDir) {
  if (!existsSync(editorDir)) return null;
  const directCandidate = join(
    editorDir,
    'resources',
    'app',
    'extensions',
    'node_modules',
    'typescript',
    'lib',
    'typescript.js'
  );
  if (existsSync(directCandidate)) return directCandidate;

  for (const entry of readdirSync(editorDir)) {
    const subCandidate = join(
      editorDir,
      entry,
      'resources',
      'app',
      'extensions',
      'node_modules',
      'typescript',
      'lib',
      'typescript.js'
    );
    if (existsSync(subCandidate)) return subCandidate;
  }
  return null;
}

function unwrapValidTypeScript(mod) {
  const ts = mod && typeof mod.transpileModule === 'function' ? mod : mod?.default;
  if (ts && typeof ts.transpileModule === 'function' && ts.ScriptTarget) {
    return ts;
  }
  return null;
}

export function loadTypeScript() {
  const localTs = join(rootDir, 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (existsSync(localTs)) {
    const ts = unwrapValidTypeScript(require(localTs));
    if (ts) return ts;
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    for (const appName of ['Microsoft VS Code', 'antigravity', 'cursor']) {
      const found = scanEditorTypeScript(join(localAppData, 'Programs', appName));
      if (found) {
        const ts = unwrapValidTypeScript(require(found));
        if (ts) return ts;
      }
    }
  }

  const fallback = unwrapValidTypeScript(require('typescript'));
  if (fallback) return fallback;
  throw new Error('Compatible TypeScript 5 compiler API (transpileModule) not found; install esbuild or typescript@5.');
}

function resolveImport(specifier, fromFile) {
  if (Object.prototype.hasOwnProperty.call(VENDOR_REACT_ALIASES, specifier)) {
    return VENDOR_REACT_ALIASES[specifier];
  }
  if (!specifier.startsWith('.')) {
    throw new Error(`Unsupported bare import "${specifier}" in ${fromFile}`);
  }
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.js')
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) {
      return c;
    }
  }
  throw new Error(`Cannot resolve "${specifier}" imported from ${fromFile}`);
}

/**
 * Self-contained TypeScript-powered CommonJS/IIFE bundler (zero external CLI dependency).
 * Works cleanly for HTTPS server, GitHub Pages, and offline builds.
 */
export function bundleEntryToIife(entryFile, outFile) {
  const ts = loadTypeScript();
  const fileToId = new Map();
  const modules = [];

  function visit(absPath) {
    if (fileToId.has(absPath)) {
      return fileToId.get(absPath);
    }
    const id = modules.length;
    fileToId.set(absPath, id);
    modules.push(null);

    const raw = readFileSync(absPath, 'utf8');
    const transpiled = ts.transpileModule(raw, {
      fileName: absPath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        allowJs: true,
        removeComments: false
      }
    });

    const code = transpiled.outputText.replace(
      /\brequire\(\s*(['"])([^'"]+)\1\s*\)/g,
      (_match, _q, spec) => {
        const depAbs = resolveImport(spec, absPath);
        const depId = visit(depAbs);
        return `__req(${depId})`;
      }
    );

    modules[id] = code;
    return id;
  }

  const entryId = visit(resolve(entryFile));
  const chunks = [
    '(function() {\n"use strict";\nvar __modules = [\n'
  ];

  for (let i = 0; i < modules.length; i++) {
    chunks.push(
      `function(require, module, exports, __req) {\n${modules[i]}\n}${
        i < modules.length - 1 ? ',\n' : '\n'
      }`
    );
  }

  chunks.push(
    '];\nvar __cache = new Array(__modules.length);\n' +
      'function __req(id) {\n' +
      '  if (__cache[id]) return __cache[id].exports;\n' +
      '  var mod = { exports: {} };\n' +
      '  __cache[id] = mod;\n' +
      '  __modules[id](function() { throw new Error("Dynamic require unsupported"); }, mod, mod.exports, __req);\n' +
      '  return mod.exports;\n' +
      '}\n' +
      `__req(${entryId});\n` +
      '})();\n'
  );

  writeFileSync(outFile, chunks.join(''), 'utf8');
  return modules.length;
}

function ensureVendorReactShims() {
  const reactDir = join(rootDir, 'node_modules', 'react');
  if (!existsSync(join(reactDir, 'package.json'))) {
    mkdirSync(reactDir, { recursive: true });
    writeFileSync(
      join(reactDir, 'package.json'),
      JSON.stringify(
        {
          name: 'react',
          version: '19.3.0',
          type: 'module',
          main: './index.js',
          exports: {
            '.': './index.js',
            './jsx-runtime': './jsx-runtime.js',
            './jsx-dev-runtime': './jsx-runtime.js'
          }
        },
        null,
        2
      ),
      'utf8'
    );
    writeFileSync(
      join(reactDir, 'index.js'),
      "export * from '../../vendor/react-runtime/react/esm-index-production.js';\nexport { default } from '../../vendor/react-runtime/react/esm-index-production.js';\n",
      'utf8'
    );
    writeFileSync(
      join(reactDir, 'jsx-runtime.js'),
      "export * from '../../vendor/react-runtime/react/esm-jsx-runtime-production.js';\nexport { default } from '../../vendor/react-runtime/react/esm-jsx-runtime-production.js';\n",
      'utf8'
    );
  }

  const reactDomDir = join(rootDir, 'node_modules', 'react-dom');
  if (!existsSync(join(reactDomDir, 'package.json'))) {
    mkdirSync(reactDomDir, { recursive: true });
    writeFileSync(
      join(reactDomDir, 'package.json'),
      JSON.stringify(
        {
          name: 'react-dom',
          version: '19.3.0',
          type: 'module',
          main: './index.js',
          exports: {
            '.': './index.js',
            './client': './client.js'
          }
        },
        null,
        2
      ),
      'utf8'
    );
    writeFileSync(
      join(reactDomDir, 'index.js'),
      "export * from '../../vendor/react-runtime/react-dom/esm-index-production.js';\nexport { default } from '../../vendor/react-runtime/react-dom/esm-index-production.js';\n",
      'utf8'
    );
    writeFileSync(
      join(reactDomDir, 'client.js'),
      "export * from '../../vendor/react-runtime/react-dom/esm-client-production.js';\nexport { default } from '../../vendor/react-runtime/react-dom/esm-client-production.js';\n",
      'utf8'
    );
  }
}

export function buildProject({ minify = false, sourcemap = true, clean = true } = {}) {
  const startTime = performance.now();
  if (clean && existsSync(distDir)) {
    rmSync(distDir, { recursive: true, force: true });
  }
  mkdirSync(distDir, { recursive: true });

  const esbuildBin = findEsbuild();
  const entry = join(rootDir, 'src', 'main.tsx');
  const outBundle = join(distDir, 'bundle.js');

  if (esbuildBin) {
    ensureVendorReactShims();
    const args = [
      entry,
      '--bundle',
      '--format=iife',
      '--target=es2022',
      '--jsx=automatic',
      `--outfile=${outBundle}`
    ];
    if (sourcemap) args.push('--sourcemap');
    if (minify) args.push('--minify');
    execFileSync(esbuildBin, args, { cwd: rootDir, stdio: 'inherit' });
  } else {
    const count = bundleEntryToIife(entry, outBundle);
    console.log(`[ATune Build] TypeScript bundler compiled ${count} modules -> dist/bundle.js`);
  }

  // Bundle/copy CSS
  const cssSrc = join(rootDir, 'src', 'styles.css');
  if (existsSync(cssSrc)) {
    copyFileSync(cssSrc, join(distDir, 'styles.css'));
  }

  // Copy index.html
  const htmlSrc = join(rootDir, 'index.html');
  if (existsSync(htmlSrc)) {
    copyFileSync(htmlSrc, join(distDir, 'index.html'));
  }

  // Copy public assets if present
  const publicDir = join(rootDir, 'public');
  if (existsSync(publicDir)) {
    for (const file of readdirSync(publicDir)) {
      copyFileSync(join(publicDir, file), join(distDir, file));
    }
  }

  // Bypass Jekyll processing on GitHub Pages
  writeFileSync(join(distDir, '.nojekyll'), '', 'utf8');

  const elapsed = (performance.now() - startTime).toFixed(1);
  console.log(`[ATune Build] Bundled React 19 + Canvas studio in ${elapsed}ms -> dist/`);
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  buildProject({
    minify: process.argv.includes('--minify'),
    sourcemap: !process.argv.includes('--no-sourcemap')
  });
}
