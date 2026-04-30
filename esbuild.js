// ============================================================================
// 文件：esbuild.js
// 修改日期：2026-04-30
// 修改人：zls3434
// 修改目的：使用 esbuild 替代 tsc 进行构建，支持 CodeMirror 6 的 ESM 模块打包
// 主要功能：将扩展主进程代码和 WebView 端代码分别打包为独立的 JS 文件
// 项目角色：作为项目构建系统的核心脚本，npm run build / npm run watch 均调用此脚本
//
// 为什么选择 esbuild：
//   1. CodeMirror 6 是纯 ESM 模块，不支持 CommonJS require() 方式引入
//   2. tsc 只做类型检查和语法转换，不做模块打包，无法将 ESM 依赖内联到单个文件
//   3. esbuild 是极速打包器，支持 ESM → IIFE 转换（webview 端需要），
//      且支持 tree-shaking 减少产物体积
//   4. webpack/vite 等也能实现，但 esbuild 配置最简洁，零配置即可满足需求
// ============================================================================

const esbuild = require('esbuild');

// 判断是否为监听模式（--watch 参数）
const isWatch = process.argv.includes('--watch');

// ============================================================================
// 通用构建配置说明
// ============================================================================
// - sourcemap: 生成 source map 以便调试时定位到 TypeScript 源码
// - minify: 生产构建时压缩代码减小体积，监听模式不压缩以加速构建
// ============================================================================

/**
 * 扩展主进程构建配置
 *
 * 目标：Node.js 环境（VSCode 扩展宿主进程）
 * 入口：src/extension.ts
 * 输出：out/extension.js
 * 格式：CommonJS（VSCode 扩展要求 main 字段指向 CJS 模块）
 * 外部依赖：vscode 模块由 VSCode 运行时提供，不打包进产物
 *
 * 设计决策：
 *   - external: ['vscode'] 避免将 vscode API 打包进产物，
 *     因为 vscode 模块只在扩展宿主进程中可用，打包会报错或增大体积
 *   - platform: 'node' 确保使用 Node.js 的模块解析规则
 *   - format: 'cjs' 确保输出 CommonJS 格式，与 package.json 的 main 字段兼容
 */
const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  target: 'ES2020',
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  sourcemap: true,
  minify: !isWatch,
};

/**
 * WebView 端构建配置
 *
 * 目标：浏览器环境（VSCode Webview 的 iframe 内）
 * 入口：src/webview.ts
 * 输出：out/webview.js
 * 格式：IIFE（立即执行函数表达式）
 *
 * 设计决策：
 *   - format: 'iife' 因为 Webview HTML 中通过 <script> 标签加载，
 *     IIFE 格式将所有代码包裹在一个自执行函数中，避免全局命名空间污染
 *   - 不设置 external，所有依赖（包括 CodeMirror 6）全部内联打包，
 *     因为 Webview 运行在独立的 iframe 中，无法访问 Node.js 模块
 *   - platform: 'browser' 确保使用浏览器的模块解析规则
 *   - target: 'chrome100' 匹配 VSCode 内置 Chromium 版本，
 *     确保现代 JS 特性（如可选链、空值合并）正确编译
 */
const webviewConfig = {
  entryPoints: ['src/webview.ts'],
  bundle: true,
  outfile: 'out/webview.js',
  target: ['chrome100'],
  platform: 'browser',
  format: 'iife',
  sourcemap: true,
  minify: !isWatch,
};

/**
 * 主构建逻辑
 *
 * 根据是否为监听模式选择不同的构建策略：
 *   - 监听模式：使用 context.watch() 持续监听文件变更并增量重建
 *   - 单次构建：使用 build() 一次性构建所有入口并退出
 *
 * @returns {Promise<void>}
 * @throws 如果构建失败，esbuild 会输出详细错误信息并设置非零退出码
 */
async function main() {
  if (isWatch) {
    // 监听模式：创建构建上下文并启动文件监听
    // 适合开发时使用，修改源码后自动重构建
    const extCtx = await esbuild.context(extensionConfig);
    const webCtx = await esbuild.context(webviewConfig);

    await extCtx.watch();
    await webCtx.watch();

    console.log('[esbuild] 监听模式已启动，修改源码后自动重构建...');
  } else {
    // 单次构建模式：执行一次完整构建后退出
    // 适合 CI/CD 或发布前构建
    await esbuild.build(extensionConfig);
    await esbuild.build(webviewConfig);

    console.log('[esbuild] 构建完成');
  }
}

// 执行构建并捕获异常
main().catch((err) => {
  console.error('[esbuild] 构建失败:', err);
  process.exit(1);
});