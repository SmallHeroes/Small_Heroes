const QA_QUEUE_ROUTE = '/api/queues/engine-qa-book';

/** @type {import('next').NextConfig} */
const nextConfig = {
  /** Keep native ffmpeg/ffprobe installers out of the webpack bundle */
  serverExternalPackages: [
    'fluent-ffmpeg',
    '@ffmpeg-installer/ffmpeg',
    '@ffprobe-installer/ffprobe',
    '@sparticuz/chromium',
    'puppeteer-core',
  ],
  typescript: {
    // TODO(production-push): flip to false once `npm run check` is green in CI.
    // TypeScript errors don't block Turbopack compilation today;
    // `npm run check` (tsc + vitest) is the pre-push contract until then.
    ignoreBuildErrors: true,
  },
  /**
   * Ensure backend asset files (fonts, etc.) are included in the serverless
   * function bundle on Vercel. Without this, existsSync returns false and
   * print-ready PDF generation silently fails.
   */
  /**
   * Bundle backend fonts + story-bank text + the Style01 reference subset into the functions that
   * read them from disk at runtime (0086 fix). resolveStyle01StyleReferencePaths() returns disk paths
   * under style-references/01 and the image loader does existsSync()->readFileSync() (NO URL fallback),
   * so these MUST be on the function disk in prod. Only the Style01 subset (style-references/01 ~24MB +
   * 01-child-template ~4MB) is bundled — Style02 (~49MB) stays excluded.
   */
  outputFileTracingIncludes: (() => {
    const STYLE01_REFS = ['./style-references/01/**/*', './style-references/01-child-template/**/*'];
    // The QA Wizard matrix validates its committed, content-addressed catalog at request time.
    // Next cannot infer these dynamic fs reads, so the Preview-only API function must carry the
    // catalog and its candidate records. The runtime flag and dev-only guard still fail closed;
    // this include only makes the already-authorized files reachable when those gates are open.
    const WIZARD_QA_AUTHORITIES = ['./qa-authorities/wizard/**/*'];
    const WIZARD_QA_STORIES = [
      './story-bank/qa-autonomous-20260815-v1/**/*',
      './story-pipeline/05_storyboard_inputs/autonomous-20260815-v1/**/*',
    ];
    // Fresh Wizard selection reads the mutable v4 locator once; render workers
    // then load only the immutable revision frozen on the Order. Set Board
    // registries are likewise read-only runtime authority for the bind stage.
    const VISUAL_PACKAGE_V4_AUTHORITIES = ['./visual-packages/approved/**/*'];
    // A current package may bind a product-accepted immutable Story Source
    // revision instead of the historical story-bank. The runtime parser admits
    // only the exact accepted/<storyKey>/revisions/<digest>/integrated.md form;
    // these dynamic fs reads must therefore be traced into every selecting or
    // rendering function.
    const PRODUCT_ACCEPTED_STORY_REVISIONS = [
      './story-pipeline/04_approved_story_sources/accepted/**/*',
    ];
    const SET_IDENTITY_BOARD_REGISTRY = ['./set-identity-boards/**/*'];
    // (#35) The Style01 multi-view companion sheets (public/companions/<id>/style01-sheets/**) have NO URL fallback:
    // resolveStyle01CompanionReferencePaths() does existsSync()->readFileSync() on the FUNCTION disk. Bundle them
    // into the render functions so the strong multi-view anchor is reachable in serverless (~49 files: 42 png + 7
    // manifest.json). The exclude below is narrowed to public/companions/**/*.jpg so it can't strip these (Next 15
    // applies excludes AFTER includes to the combined set — an exclude that matched these would delete them).
    const STYLE01_COMPANION_SHEETS = ['./public/companions/*/style01-sheets/**/*'];
    const includes = {
      '/api/generate': ['./backend/assets/fonts/**/*', './story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/generate/worker': ['./backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*', './story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/wizard/personal': [...STYLE01_COMPANION_SHEETS],
      // Next15 normalizes its app/page entry to /app here; the post-build policy uses public /.
      // Separate negative globs match exactly those two roots without matching child/API routes.
      '!/?*': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './public/Images/personal-companions/**/*', './public/voice-samples/**/*'],
      '!/!(app)': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './public/Images/personal-companions/**/*', './public/voice-samples/**/*'],
      '/api/engine-site/v1/**': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      [QA_QUEUE_ROUTE]: [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      '/personal/book/**': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      '/personal/review/**': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      '/api/generate/cron/outbox': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      '/api/generate/cron/exceptions': [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'],
      '/api/release/v1/generate/worker': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/release/v1/generate/resume': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES],
      '/api/generate/cron/sweep': ['./backend/assets/fonts/**/*', './node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*', './story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/dev/generation/resume': ['./story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/dev/runtime-authority-preflight': ['./story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/dev/wizard-preorder-attestation': ['./story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/release/v1/preorder': [...WIZARD_QA_AUTHORITIES, ...WIZARD_QA_STORIES, ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY],
      '/api/debug/regen-page': ['./story-bank/**/*', ...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES, ...SET_IDENTITY_BOARD_REGISTRY, ...STYLE01_REFS, ...STYLE01_COMPANION_SHEETS],
      '/api/wizard/mvp-matrix': [
        ...WIZARD_QA_AUTHORITIES,
        ...WIZARD_QA_STORIES,
        ...PRODUCT_ACCEPTED_STORY_REVISIONS,
        ...VISUAL_PACKAGE_V4_AUTHORITIES,
        ...STYLE01_COMPANION_SHEETS,
      ],
      '/api/wizard/product-truth': [
        ...WIZARD_QA_STORIES,
        ...PRODUCT_ACCEPTED_STORY_REVISIONS,
        ...VISUAL_PACKAGE_V4_AUTHORITIES,
      ],
      '/api/orders': [
        ...WIZARD_QA_STORIES,
        ...PRODUCT_ACCEPTED_STORY_REVISIONS,
        ...VISUAL_PACKAGE_V4_AUTHORITIES,
      ],
      '/api/release/v1/orders': [
        ...PRODUCT_ACCEPTED_STORY_REVISIONS,
        ...VISUAL_PACKAGE_V4_AUTHORITIES,
      ],
      '/api/release/v1/checkout': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES],
      '/api/release/v1/fake-payment/confirm': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES],
      '/api/release/v1/generate/status': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES],
      '/release/v1/fake-payment': [...PRODUCT_ACCEPTED_STORY_REVISIONS, ...VISUAL_PACKAGE_V4_AUTHORITIES],
      '/api/orders/[orderId]/power-card': ['./story-bank/**/*', './node_modules/@sparticuz/chromium/**/*'],
    };
    const engineAssets = [...STYLE01_COMPANION_SHEETS, ...STYLE01_REFS, './backend/assets/fonts/**/*', './public/Images/personal-companions/**/*', './public/voice-samples/**/*'];
    for (const route of ['/api/engine-site/v1/**', '/personal/book/**', '/personal/review/**', '/wizard/personal', '/personal/orders/**', '/api/checkout', '/api/generate/worker', '/api/generate/cron/**', QA_QUEUE_ROUTE]) {
      includes[route] = [...new Set([...(includes[route] || []), ...engineAssets])];
    }
    return includes;
  })(),
  /**
   * Keep serverless functions under Vercel's 250MB cap (Goal A / 0083; 0086 ref-load fix).
   * Real size offenders (route-specific): ffmpeg+ffprobe (used ONLY by backend/providers/video.ts →
   * /api/orders/[orderId]/video) and @sparticuz/chromium (used ONLY by the power-card PDF route).
   * Those stay excluded everywhere else. public/companions (~90MB) is excluded from the functions but
   * remains CDN-served from /public — companion refs resolve to a CDN URL via mergeGptImageReferenceSources
   * (baseUrl passed in /api/generate), so the render fetches them by URL. Style01 refs are bundled on
   * disk (see outputFileTracingIncludes) because they have NO URL fallback; only Style02 is excluded.
   * /api/generate imports optional legacy video; its contains-matched tracing rule also covers the
   * worker/crons. R2: keep MEDIA there for personal narration and existing legacy media consumers.
   * This changes tracing only, not legacy video/narration logic or entitlements.
   */
  outputFileTracingExcludes: (() => {
    const MEDIA = ['./node_modules/@ffmpeg-installer/**/*', './node_modules/@ffprobe-installer/**/*'];
    const HEADLESS = ['./node_modules/@sparticuz/chromium/**/*', './node_modules/puppeteer-core/**/*'];
    const COMPANIONS = ['./public/companions/**/*']; // CDN-served; companion refs fetched by URL in prod
    // (#35) Render routes bundle the Style01 companion sheets on disk (see outputFileTracingIncludes) — those are
    // .png + manifest.json with NO URL fallback. Exclude ONLY the raw .jpg source refs (CDN-served by URL) so the
    // exclude can't strip the sheets (Next 15 applies excludes to the combined set AFTER includes). Every non-sheet
    // companion file is a .jpg; the sheets are .png/.json, so this narrowing is exact.
    const COMPANIONS_SOURCE_JPGS = ['./public/companions/**/*.jpg'];
    const STYLE02 = ['./style-references/02/**/*', './style-references/style-02-locked-samples/**/*']; // not used by Style01
    const STYLE01_HISTORICAL = [
      './style-references/01/_archive/**/*',
      './style-references/01/_candidates/**/*',
    ];
    const ALL_STYLE = ['./style-references/**/*'];
    const ALL_OUTPUTS = ['./outputs/**/*'];
    const ALL_PUBLIC = ['./public/**/*'];
    const SITE_MEDIA = [
      './public/Images/**/*',
      './public/Videos/**/*',
      './public/art-styles/**/*',
      './public/gallery/**/*',
      './public/voice-samples/**/*',
    ];
    const UNUSED_OPTION_UI = SITE_MEDIA.filter(pattern => !pattern.startsWith('./public/Images/') && !pattern.startsWith('./public/voice-samples/'));
    UNUSED_OPTION_UI.push('./public/Images/*.*', './public/Images/!(personal-companions)/**');
    // Generation routes: keep Style01 refs (bundled via includes) + story-bank; drop media/headless +
    // companions (CDN) + Style02.
    const GENERATION_ROUTES = [
      '/api/generate',
      '/api/generate/worker',
      '/api/release/v1/generate/worker',
      '/api/generate/cron/sweep',
      '/api/dev/generation/resume',
      '/api/dev/runtime-authority-preflight',
      '/api/dev/wizard-preorder-attestation',
      '/api/release/v1/preorder',
      '/api/debug/regen-page',
    ];
    // Payment / status / webhook routes never render — drop every asset + heavy dep.
    const LEAN_ROUTES = [
      '/api/orders',
      '/api/release/v1/orders',
      '/api/generate/status',
      '/api/release/v1/checkout',
      '/api/release/v1/fake-payment/confirm',
      '/api/release/v1/generate/status',
      '/api/release/v1/generate/resume',
      '/release/v1/fake-payment',
      '/api/payme/return',
      '/api/webhooks/payme',
      '/api/webhooks/stripe',
      '/api/dev/fake-payment/confirm',
    ];
    // Never package environment/account state. The post-build checker enforces this on every platform before file IO.
    const excludes = { '**': ['**/.env', '**/.env.*', '**/.envrc', '**/.git-credentials', '**/.yarnrc.yml', '**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/.npmrc', '**/.pypirc', '**/.netrc', '**/.git/**', '**/.vercel/**', '**/.ssh/**', '**/.aws/**', '**/.codex/**', '**/.claude/**', './_review/**/*'] };
    // Current Style01 resolvers name the four locked root references. These retired auditions
    // are not runtime authorities for any style; retain them on disk, outside every function.
    excludes['**'].push(...STYLE01_HISTORICAL);
    // Generation/render routes: keep the bundled Style01 companion sheets (.png/.json) but still drop the raw .jpg
    // companion source refs (CDN-served) + media/headless + Style02.
    for (const r of GENERATION_ROUTES) {
      excludes[r] = [
        // Next uses contains:true: /api/generate also matches worker and ALL its crons.
        ...(r === '/api/generate' || r.startsWith('/api/generate/') ? [] : MEDIA),
        ...HEADLESS,
        ...COMPANIONS_SOURCE_JPGS,
        ...STYLE02,
        ...(r === '/api/generate' || r.startsWith('/api/generate/') ? UNUSED_OPTION_UI : SITE_MEDIA),
        ...ALL_OUTPUTS,
      ];
    }
    // The versioned preorder is authority-only; it never renders or reads local
    // style/companion pixels. Keep its explicit catalog/source/package/Board
    // includes while allowing ordinary code-dependency tracing to remain intact.
    excludes['/api/release/v1/preorder'] = [
      ...MEDIA,
      ...HEADLESS,
      ...ALL_PUBLIC,
      ...ALL_STYLE,
      ...ALL_OUTPUTS,
    ];
    // A release/v1 worker is package-v4-only. Its accepted Story Source is traced
    // explicitly above; historical story-bank trees and superseded Style01
    // auditions must not enter this function. The four canonical root refs and
    // the child-template authority remain explicitly included.
    excludes['/api/release/v1/generate/worker'].push(
      './story-bank/**/*',
      ...STYLE01_HISTORICAL,
    );
    for (const r of LEAN_ROUTES) {
      excludes[r] = [
        ...MEDIA,
        // /api/orders is contains-matched to its power-card child, which really executes Chromium.
        ...(r === '/api/orders' ? [] : HEADLESS),
        ...ALL_PUBLIC,
        ...ALL_STYLE,
        ...ALL_OUTPUTS,
        ...(r === '/api/orders' ? [] : ['./story-bank/**/*']),
      ];
    }
    // These legacy traces pick up root-level site images through broad filesystem tracing.
    // Their consumers keep nested Wizard options, CDN URLs and native audio dependencies.
    for (const route of ['/api/dev/personal-wizard/intake/audio', '/api/dev/personal-wizard/intake/status',
      '/api/dev/personal-wizard/book', '/api/dev/personal-wizard/simple-book', '/api/my-books'])
      excludes[route] = ['./public/Images/*.*'];
    // dev story-bank browser lists the bank → keep story-bank, drop media/headless/companions/all-style.
    excludes['/api/dev/story-bank'] = [...MEDIA, ...HEADLESS, ...COMPANIONS, ...ALL_STYLE, ...ALL_OUTPUTS];
    // This debug route hard-403s on every Vercel deployment. Keep the restored
    // Landing marketing media out of its serverless trace so those CDN assets
    // cannot push the otherwise unreachable function over Vercel's bundle cap.
    excludes['/api/debug/replicate-image'] = [
      ...MEDIA,
      ...HEADLESS,
      ...COMPANIONS,
      ...ALL_STYLE,
      './story-bank/**/*',
      './public/Videos/**/*',
      './public/Images/**/*',
      ...ALL_OUTPUTS,
    ];
    // Personal routes previously had includes only. Keep their real runtime authority families/media,
    // not the unrelated UI, retired Style02 or historical design candidates pulled in by dynamic fs reads.
    const ENGINE_ROUTES = ['/api/engine-site/v1/**', '/personal/book/**', '/personal/review/**', '/wizard/personal', '/personal/orders/**', '/api/checkout', '!/?*', '!/!(app)', QA_QUEUE_ROUTE];
    for (const route of ENGINE_ROUTES) excludes[route] = [...HEADLESS, ...COMPANIONS_SOURCE_JPGS, ...STYLE02,
      ...STYLE01_HISTORICAL, ...UNUSED_OPTION_UI, ...ALL_OUTPUTS,
      ...(['/api/engine-site/v1/**', '/personal/book/**', '/personal/review/**', QA_QUEUE_ROUTE].includes(route) ? ['./story-bank/**/*'] : [])];
    // Shared workers still need the legacy bank and native media; trim historical style candidates only.
    excludes['/api/generate'].push(...STYLE01_HISTORICAL);
    return excludes;
  })(),
  /**
   * Legacy .html entry points and direct /public/HTML/*.html URLs -> canonical
   * paths. Query string is preserved by Next (not listed in destination).
   */
  async redirects() {
    return [
      { source: '/index.html', destination: '/', permanent: true },
      { source: '/wizard.html', destination: '/wizard', permanent: true },
      { source: '/generating.html', destination: '/generating', permanent: true },
      { source: '/ready.html', destination: '/ready', permanent: true },
      { source: '/reader.html', destination: '/reader', permanent: true },
      { source: '/login.html', destination: '/login', permanent: true },
      { source: '/my-books.html', destination: '/my-books', permanent: true },
      { source: '/HTML/index.html', destination: '/', permanent: true },
      { source: '/HTML/wizard.html', destination: '/wizard', permanent: true },
      { source: '/HTML/generating.html', destination: '/generating', permanent: true },
      { source: '/HTML/ready.html', destination: '/ready', permanent: true },
      { source: '/HTML/reader.html', destination: '/reader', permanent: true },
      { source: '/HTML/login.html', destination: '/login', permanent: true },
      { source: '/HTML/my-books.html', destination: '/my-books', permanent: true },
    ];
  },
  async rewrites() {
    return {
      /**
       * beforeFiles: legacy HTML shells only where App Router has no matching page.
       * Rollback: restore `{ source: '/', destination: '/HTML/index.html' }` here
       * to revert to the legacy landing if the React port breaks.
       */
      beforeFiles: [],
      afterFiles: [
        { source: '/gate', destination: '/HTML/gate.html' },
        { source: '/wizard', destination: '/HTML/wizard.html' },
        { source: '/ready', destination: '/HTML/ready.html' },
        { source: '/reader', destination: '/HTML/reader.html' },
        { source: '/login', destination: '/HTML/login.html' },
      ],
    };
  },
};

module.exports = nextConfig;
