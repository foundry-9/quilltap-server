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
  outputFileTracingIncludes: {
    '/*': [
      './node_modules/zod/**/*',
      './node_modules/yaml/**/*',
      './node_modules/better-sqlite3/**/*',
      './node_modules/node-pty/**/*',
      './node_modules/sharp/**/*',
      './node_modules/ws/**/*',
      './node_modules/@img/**/*',
      './node_modules/@napi-rs/**/*',
      './node_modules/pdfjs-dist/**/*',
      './node_modules/@xterm/**/*',
      // PostCSS scopes version 2 theme CSS at load (lib/themes/engine/scope.ts);
      // server.ts and the WebSocket entries keep it external, so it and its
      // dependencies must ship in the standalone tree.
      './node_modules/postcss/**/*',
      './node_modules/nanoid/**/*',
      './node_modules/picocolors/**/*',
      './node_modules/source-map-js/**/*',
      // Theme fonts (Calliope Live, Spec F): fontkit reads them, wawoff2
      // converts them at install. Both are external, so they and fontkit's
      // dependencies ship in the standalone tree.
      './node_modules/fontkit/**/*',
      './node_modules/wawoff2/**/*',
      './node_modules/restructure/**/*',
      './node_modules/brotli/**/*',
      './node_modules/base64-js/**/*',
      './node_modules/dfa/**/*',
      './node_modules/clone/**/*',
      './node_modules/tiny-inflate/**/*',
      './node_modules/unicode-trie/**/*',
      './node_modules/unicode-properties/**/*',
      './node_modules/fast-deep-equal/**/*',
      './node_modules/@swc/helpers/**/*',
      './node_modules/pako/**/*',
      // The host's copy of the plugin SDK (plugins/dist/_sdk/, lent to every
      // plugin) requires `openai` from the app in its `/openai-compatible`
      // entry, and no host code imports `openai`, so tracing never finds it.
      // Only its CommonJS files and package.json files (3.6 MB of 35 MB; it
      // has no dependencies of its own). refactor-4-17-first-party-plugins.md §5.4.
      './node_modules/openai/**/*.js',
      './node_modules/openai/**/package.json',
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
    // Proxy/middleware body size limit - allow large import/export and backup files
    // Default is 10MB which truncates .qtap import files with memories.
    // Bumped to 10GB so the streaming NDJSON .qtap imports (which can run
    // multi-GB once full memory sets are included) aren't rejected at the
    // proxy layer. The import path itself streams line-by-line; only one
    // record's worth of bytes is held in a V8 string at a time.
    proxyClientMaxBodySize: '10gb',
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

  // Security headers
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'geolocation=(), microphone=(), camera=()',
          },
        ],
      },
      {
        // The page CSP goes everywhere except the routes that serve stored
        // bytes (lib/api/serve-stored-bytes.ts), which send a stricter
        // sandbox policy of their own. Next lets a config header win over a
        // route's header of the same name, so those paths must be left out
        // here or their policy never reaches the browser.
        source:
          '/:path((?!api/v1/files/|api/v1/mount-points/|api/themes/|api/v1/chats/[^/]+/qtap-target|api/v1/system/dynamic-backgrounds).*)',
        headers: [
          {
            // Set here rather than in proxy.ts so it reaches every response,
            // request bodies and static assets (SVG included) alike.
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-eval' 'unsafe-inline'", // Next.js requires unsafe-eval
              "style-src 'self' 'unsafe-inline'", // Tailwind requires unsafe-inline
              "img-src 'self' data: https:",
              "font-src 'self' data:",
              "connect-src 'self' https://api.openai.com https://api.anthropic.com https://openrouter.ai",
              "frame-src 'self'",
              "frame-ancestors 'self'",
            ].join('; '),
          },
        ],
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
    // createRequire with dynamic argument (process.cwd()) — webpack can't parse it but it works at runtime
    config.ignoreWarnings.push({
      module: /lib\/cli-core\/plugins\/load-module\.ts/,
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
