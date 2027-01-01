// Android 渲染层打包脚本：把 android/entry.ts 及其依赖打成 WebView 可用的单文件 bundle。
// 用法：node build.mjs [--dev]
//
// 关键边界处理（其余依赖均干净，无需 alias）：
//   · 上游 0.4.14 的 settings.ts / settings/bridge.ts 含 DSH 平台 primitives 的 React 设置页组件，
//     不能进 bundle。这里用 onResolve 插件把「settings 桥」定向替换成 android/petbridge.ts
//     （同形状的单例：{ current, reload, template } + Android 追加的 clickFeedback / homeCallbacks）。
//   · pet.ts 的 JSX 是手写 h(...) 调用形态，不经过 JSX 语法转换；
//     h 由入口从 react/jsx-runtime 取到后注入 makePetUI。因此无需配置 jsx 选项。
//   · react / react-dom 走真实依赖（package.json 已安装 18.3.1）打进 bundle，
//     WebView 内无 node_modules，必须是自包含单文件 → bundle: true, format: 'iife'。
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const abs = (p) => resolve(here, p);

const dev = process.argv.includes('--dev');

/**
 * 把 settings 桥定向到 Android 桩：
 *   - 任意 importer 里的 `.../settings/bridge.ts`（相对路径以 settings/bridge.ts 结尾）
 *   - `src/client/pet/card/runtime.ts` 里的 `../../settings.ts`
 */
const settingsRedirectPlugin = {
  name: 'dsh-pet-settings-redirect',
  setup(b) {
    b.onResolve({ filter: /settings(\/bridge)?\.ts$/ }, (args) => {
      const imp = args.importer.replaceAll('\\', '/');
      const spec = args.path.replaceAll('\\', '/');
      const isBridge = spec.endsWith('settings/bridge.ts');
      const isRuntimeSettings =
        !isBridge && spec.endsWith('settings.ts') && imp.endsWith('/src/client/pet/card/runtime.ts');
      if (isBridge || isRuntimeSettings) return { path: abs('android/petbridge.ts') };
      return undefined;
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: [abs('android/entry.ts')],
  outfile: abs('dist/dsh-pet.js'),
  bundle: true,
  format: 'iife',
  globalName: 'DshPetApp',
  platform: 'browser',
  target: ['es2020', 'chrome100'],
  // WebView 无 node_modules：react 的 process.env.NODE_ENV 需显式注入
  define: {
    'process.env.NODE_ENV': dev ? '"development"' : '"production"',
  },
  // react-dom 生产中走压缩包；显式避免误留 dev 分支
  minify: !dev,
  sourcemap: dev ? 'inline' : true,
  legalComments: 'eof', // MIT 版权声明保留在产物末尾
  charset: 'utf8',
  logLevel: 'info',
  plugins: [settingsRedirectPlugin],
};

const baifanOptions = {
  entryPoints: [abs('android/baifan-entry.ts')],
  outfile: abs('dist/baifan.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020', 'chrome100'],
  define: {
    'process.env.NODE_ENV': dev ? '"development"' : '"production"',
  },
  minify: !dev,
  sourcemap: dev ? 'inline' : true,
  legalComments: 'eof',
  charset: 'utf8',
  logLevel: 'info',
};

const result = await build(options);
console.log('[build] done → dist/dsh-pet.js');
if (result.errors.length) process.exit(1);
const baifanResult = await build(baifanOptions);
console.log('[build] done → dist/baifan.js');
if (baifanResult.errors.length) process.exit(1);
