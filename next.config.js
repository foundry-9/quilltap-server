// The server bundle's external packages and their run-time closure
// (server/externals.json, read by vite.config.ts too). Each must ship in the
// standalone tree, since nothing in the bundle carries them.
const serverExternals = require('./server/externals.json');
const SERVER_EXTERNAL_INCLUDES = serverExternals.closure.flatMap((name) => {
  const entry = serverExternals.external.find((external) => external.name === name);
  return (entry?.files ?? ['**/*']).map((glob) => `./node_modules/${name}/${glob}`);
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output for Docker deployments
  output: 'standalone',

  // `next build` type-checks with a config that leaves tests out. `npx tsc`
  // checks the tests colocated under lib/, components/ and app/;
  // `npm run typecheck:tests` checks __tests__/ and scripts/. Colocated tests
  // import helpers from the root __tests__/, which .dockerignore keeps out of
  // the image build, so type-checking them there failed the Docker build.
  typescript: {
    tsconfigPath: 'tsconfig.build.json',
  },

  // Dev indicator position (bottom-right instead of default bottom-left)
  devIndicators: {
    position: 'bottom-right',
  },

  // External packages that the main app needs at runtime
  // NOTE: LLM provider SDKs are now bundled INTO plugin output files, so they
  // don't need to be listed here. Only packages used directly by the main app
  // (not plugins) need to be in serverExternalPackages.
  serverExternalPackages: [
    'zod',              // Used throughout the app
    'better-sqlite3',   // Native module for SQLite database
    'node-pty',         // Native module for terminal control
    'sharp',            // Native image processing (platform-specific binaries)
    '@napi-rs/canvas',  // Native canvas backend used by pdfjs-dist for PDF rendering
    'pdfjs-dist',       // Must load natively: pdfjs-dist finds @napi-rs/canvas (its DOMMatrix polyfill) via createRequire(import.meta.url), which webpack bakes to the build machine's path
    'ws',               // WebSocket library for terminal streaming
    'fontkit',          // Reads uploaded theme fonts (lib/themes/font-info.ts)
    'wawoff2',          // WOFF2 encoder (WebAssembly) for theme fonts at install (lib/themes/convert-fonts.ts)
  ],

  // Include dependencies in standalone output for Docker deployments
  // NOTE: A plugin bundles its own third-party code; what the host lends a
  // plugin at load (zod, and openai for the lent SDK) must be listed here.
  // The server bundle's externals and their whole closure come first, from
  // server/externals.json (server-externals.test.ts holds the closure); the
  // hand-written entries after them are what the pages and the plugins need.
  outputFileTracingIncludes: {
    '/*': [
      ...SERVER_EXTERNAL_INCLUDES,
      './node_modules/yaml/**/*',
      './node_modules/ws/**/*',
      './node_modules/@img/**/*',
      './node_modules/@napi-rs/**/*',
      './node_modules/@xterm/**/*',
      // PostCSS scopes version 2 theme CSS at load (lib/themes/engine/scope.ts),
      // which the pages reach too; it and its dependencies ship in the
      // standalone tree.
      './node_modules/postcss/**/*',
      './node_modules/nanoid/**/*',
      './node_modules/picocolors/**/*',
      './node_modules/source-map-js/**/*',
      // Theme fonts (Calliope Live, Spec F): fontkit, wawoff2 and fontkit's
      // dependencies ship through server/externals.json's closure above.
      // `openai` (required by the lent plugin SDK's `/openai-compatible`
      // entry, never by host code) comes from server/externals.json above,
      // with only its CommonJS files and package.json files.
      './first-startup/**/*',
      './themes/bundled/**/*',
    ],
  },

  // Exclude project root files that get unintentionally traced via dynamic
  // filesystem operations in paths.ts (os.homedir, process.cwd, etc.)
  outputFileTracingExcludes: {
    '/*': [
      './next.config.js',
      './next.config.mjs',
      './next.config.ts',
    ],
  },

  // Experimental features
  experimental: {
    serverActions: {
      bodySizeLimit: '100mb',
    },
  },

  // Image optimization configuration
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
        port: '',
        pathname: '/**',
      },
    ],
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 60,
  },

  // Production optimizations
  compress: true,
  poweredByHeader: false,

  // The landing redirect is a real HTTP 307, sent before any rendering. As a
  // `redirect()` inside app/page.tsx it is thrown after the root layout has
  // started streaming, so Next answers 200 and leaves the client router to
  // perform it after hydration; on a cold dev start the on-demand compile of
  // /workspace then reloaded `/` before that redirect landed, in a loop.
  // app/page.tsx keeps the same redirect as a fallback.
  async redirects() {
    return [
      {
        source: '/',
        destination: '/workspace?open=home',
        permanent: false,
      },
    ];
  },

  // Turbopack configuration (Next.js 16+ uses Turbopack by default)
  // Equivalent of webpack resolve.fallback for client-side bundles:
  // Server-only modules (fs, net, tls, etc.) get stubbed out when imported
  // from client component trees.
  turbopack: {
    resolveAlias: {
      fs: { browser: './lib/stubs/empty.js' },
      net: { browser: './lib/stubs/empty.js' },
      tls: { browser: './lib/stubs/empty.js' },
      'better-sqlite3': { browser: './lib/stubs/empty.js' },
      'node-pty': { browser: './lib/stubs/empty.js' },
      'ws': { browser: './lib/stubs/empty.js' },
    },
  },

  // Webpack optimizations (used when building with --webpack flag)
  webpack: (config, { isServer }) => {
    if (!isServer) {
      // Don't resolve 'fs' module on the client to prevent errors
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        net: false,
        tls: false,
        'better-sqlite3': false,
        'node-pty': false,
        'ws': false,
      };
    } else {
      // Mark native modules as external on server to prevent bundling
      config.externals = config.externals || [];
      if (Array.isArray(config.externals)) {
        config.externals.push(({ context, request }, callback) => {
          // Exclude any requests that point to the plugins/dist directory
          if (request && request.includes('plugins/dist/')) {
            return callback(null, `commonjs ${request}`);
          }
          // Exclude native modules from bundling
          if (request === 'better-sqlite3') {
            return callback(null, `commonjs ${request}`);
          }
          if (request === 'node-pty') {
            return callback(null, `commonjs ${request}`);
          }
          if (request === 'ws') {
            return callback(null, `commonjs ${request}`);
          }
          // Preserve node:module so createRequire works at runtime for dynamic plugin loading
          if (request === 'node:module') {
            return callback(null, `commonjs ${request}`);
          }
          callback();
        });
      }
    }

    // Suppress warnings about dynamic requires in plugin loading code
    // These are intentional - plugins are loaded at runtime using require()
    config.ignoreWarnings = config.ignoreWarnings || [];
    // Pattern for "Critical dependency" warnings from dynamic require usage
    config.ignoreWarnings.push({
      module: /lib\/cli-core\/plugins\/load-module\.ts/,
      message: /Critical dependency/,
    });
    config.ignoreWarnings.push({
      module: /lib\/plugins\/provider-registry\.ts/,
      message: /Critical dependency/,
    });
    config.ignoreWarnings.push({
      module: /lib\/themes\/theme-registry\.ts/,
      message: /Critical dependency/,
    });
    // createRequire with dynamic argument (process.cwd()) — webpack can't parse it but it works at runtime.
    // lib/utils/node-require.ts is the one place it is called (Node's own require, rooted at the app).
    config.ignoreWarnings.push({
      module: /lib\/utils\/node-require\.ts/,
      message: /module\.createRequire failed parsing argument/,
    });
    config.ignoreWarnings.push({
      module: /lib\/plugins\/provider-registry\.ts/,
      message: /module\.createRequire failed parsing argument/,
    });
    // Also catch "Can't resolve" patterns
    config.ignoreWarnings.push({
      module: /lib\/cli-core\/plugins\/load-module\.ts/,
      message: /Can't resolve/,
    });
    config.ignoreWarnings.push({
      module: /lib\/plugins\/provider-registry\.ts/,
      message: /Can't resolve/,
    });
    config.ignoreWarnings.push({
      module: /lib\/themes\/theme-registry\.ts/,
      message: /Can't resolve/,
    });

    // Production optimizations
    if (process.env.NODE_ENV === 'production') {
      config.optimization = {
        ...config.optimization,
        moduleIds: 'deterministic',
        runtimeChunk: 'single',
        splitChunks: {
          chunks: 'all',
          cacheGroups: {
            default: false,
            vendors: false,
            // Vendor chunk
            vendor: {
              name: 'vendor',
              chunks: 'all',
              test: /node_modules/,
              priority: 20,
            },
            // Common chunk
            common: {
              name: 'common',
              minChunks: 2,
              chunks: 'all',
              priority: 10,
              reuseExistingChunk: true,
              enforce: true,
            },
          },
        },
      };
    }

    return config;
  },
}

module.exports = nextConfig
