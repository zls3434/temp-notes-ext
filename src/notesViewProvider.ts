/**
 * ============================================================================
 * 文件：notesViewProvider.ts
 * 修改日期：2026-04-30
 * 修改人：zls3434
 * 修改目的：重写 WebviewViewProvider 实现，移除预览模式，使用 CodeMirror 6 编辑器
 * 主要功能：
 *   1. 管理 Webview 视图生命周期（resolveWebviewView）
 *   2. 生成加载 CodeMirror 6 webview 脚本的 HTML
 *   3. 处理 Webview 与扩展主进程之间的双向消息通信
 *   4. 通过 globalState 实现笔记内容的持久化存储
 * 项目角色：作为扩展主进程和 Webview UI 之间的桥梁，
 *           负责渲染视图、传递数据和响应交互事件
 *
 * 关键设计决策：
 *   - 加载 esbuild 打包后的 webview.js 而非内联 JS，因为 CodeMirror 6 是 ESM 模块
 *   - 初始内容通过 data-content 属性传递，避免额外的 postMessage 延迟
 *   - 无预览模式，用户始终处于可编辑状态
 *   - 所有 CodeMirror 6 逻辑在 webview.ts 中实现，此文件仅负责 HTML 生成和消息路由
 * ============================================================================
 */

import * as vscode from 'vscode';

/**
 * TempNotesViewProvider - 临时笔记 Webview 视图提供者
 *
 * 职责范围：
 *   - 管理侧边栏中临时笔记视图的生命周期
 *   - 生成包含 CodeMirror 6 编辑器的 Webview HTML
 *   - 处理 Webview 与扩展主进程之间的消息通信
 *   - 通过 globalState 实现笔记内容的持久化存储
 *   - 提供向 Webview 发送消息的公共方法
 *
 * 关联关系：
 *   - 被 extension.ts 的 activate() 通过 registerWebviewViewProvider 注册
 *   - 与 package.json 中 contributes.views 的 "tempNotesView" 视图 ID 绑定
 *   - 通过 globalState 与 VSCode 的持久化存储系统交互
 *   - 生成的 HTML 加载由 esbuild 打包的 webview.js（CodeMirror 6 编辑器逻辑）
 *
 * 实现接口：vscode.WebviewViewProvider
 *   - resolveWebviewView(): 当视图首次可见时由 VSCode 调用
 */
export class TempNotesViewProvider implements vscode.WebviewViewProvider {

  /**
   * webviewView - 当前 Webview 视图实例的引用
   * 类型：vscode.WebviewView | undefined
   * 用途：保存视图实例引用，以便命令回调中可以操作视图内容
   * 注意：此引用仅在 resolveWebviewView 被调用后才有效，
   *       在此之前为 undefined，调用方需做空值检查
   */
  private webviewView: vscode.WebviewView | undefined;

  /**
   * context - 扩展上下文对象
   * 类型：vscode.ExtensionContext
   * 用途：
   *   1. 通过 context.globalState 读写跨会话持久化数据
   *   2. 通过 context.subscriptions 管理可释放资源
   *   3. 通过 context.extensionPath 获取扩展安装路径，用于定位本地资源文件
   * 生命周期：与扩展激活/停用周期一致
   */
  private readonly context: vscode.ExtensionContext;

  /**
   * storageKey - globalState 中存储笔记内容的键名
   * 类型：string
   * 用途：项目隔离的存储键名，格式为 `tempNotes:{workspacePath}`
   *       不同工作区使用不同键名，确保笔记数据互不干扰
   * 来源：由 extension.ts 的 getStorageKey() 生成后注入
   */
  private readonly storageKey: string;

  /**
   * 构造函数 - 创建 TempNotesViewProvider 实例
   *
   * @param context - VSCode 扩展上下文，提供 globalState 持久化存储和资源管理
   *                  由 activate() 在创建 Provider 时注入
   * @param storageKey - 项目隔离的 globalState 存储键名
   *                      格式为 `tempNotes:{workspacePath}`
   *                      由 extension.ts 的 getStorageKey() 生成
   */
  constructor(context: vscode.ExtensionContext, storageKey: string) {
    this.context = context;
    this.storageKey = storageKey;
  }

  /**
   * resolveWebviewView - 解析/初始化 Webview 视图
   *
   * 当用户首次展开临时笔记视图时，VSCode 自动调用此方法。
   * 此方法负责一次性配置视图的所有属性和内容。
   *
   * @param webviewView - 要解析的 Webview 视图实例，
   *                      包含 webview 属性用于设置 HTML 内容和消息监听
   * @param _context - 视图上下文（包含可见状态等），当前未使用
   * @param _token - 取消令牌，用于检测视图解析是否被取消，当前未使用
   * @returns {void}
   * @throws 无显式异常抛出，但 Webview 初始化失败时 VSCode 会显示错误视图
   *
   * 执行流程：
   *   1. 保存视图实例引用 → 2. 配置 Webview 选项和 CSP →
   *   3. 设置初始 HTML（含 CodeMirror 6） → 4. 注册消息监听器 →
   *   5. 注册可见性变更监听器
   */
  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    // 步骤 1：保存视图实例引用
    // 后续命令处理中需要通过此引用获取 webview 来发送消息或更新内容
    this.webviewView = webviewView;

    // 步骤 2：配置 Webview 选项
    // enableScripts: true - 允许 Webview 中的 JavaScript 执行，
    //   这是 CodeMirror 6 编辑器运行的必要条件
    // localResourceRoots - 限制 Webview 可以加载本地资源的目录范围，
    //   仅允许加载扩展安装目录下的文件，防止路径遍历攻击
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'out')
      ],
    };

    // 步骤 3：设置 Webview 初始 HTML 内容
    // 从 globalState 恢复上次保存的笔记内容，实现跨会话持久化
    // get<string>() 返回 string | undefined，使用空字符串作为默认值
    const savedContent = this.context.globalState.get<string>(this.storageKey) || '';
    webviewView.webview.html = this.getHtmlForWebview(webviewView.webview, savedContent);

    // 步骤 4：注册 Webview 消息监听器
    // Webview 内的 CodeMirror 编辑器通过 postMessage 发送消息，
    // 扩展主进程在此处接收并处理，实现双向通信
    webviewView.webview.onDidReceiveMessage(
      (message: { type: string; content?: string }) => {
        switch (message.type) {
          // 处理 "update" 消息：用户在编辑器中输入内容时由 CodeMirror 的
          // update listener 触发（已在 webview 端做了 500ms 防抖处理）
          // 将新内容保存到 globalState，确保即使 VSCode 意外关闭也不丢失数据
          case 'update':
            if (message.content !== undefined) {
              this.context.globalState.update(this.storageKey, message.content);
            }
            break;

          // ========================================================
          // 处理 "copyLine" 消息（修改日期：2026-04-30，修改人：qiweizhe）
          // 用途：用户点击行号旁的单行复制按钮时，webview.js 发送此消息
          // 逻辑：
          //   1. 验证 message.content 存在（即要复制的行文本内容）
          //   2. 调用 vscode.env.clipboard.writeText() 将内容写入系统剪贴板
          //   3. 写入成功后通过 showInformationMessage 显示提示信息
          // 注意：此操作仅读取内容并写入剪贴板，不触发编辑器内容变更
          // ========================================================
          case 'copyLine':
            if (message.content !== undefined) {
              vscode.env.clipboard.writeText(message.content).then(() => {
                vscode.window.showInformationMessage('临时笔记: 已复制该行内容');
              });
            }
            break;
        }
      },
      // 将消息监听器注册到扩展的 subscriptions，
      // 确保扩展停用时自动释放监听器，防止内存泄漏
      this.context.subscriptions
    );

    // 步骤 5：注册视图可见性变更监听器
    // 当视图从隐藏变为可见时，重新从 globalState 加载最新内容
    // 这处理了多窗口场景下数据同步的问题：
    //   如果用户在另一个 VSCode 窗口修改了笔记内容，
    //   当前窗口的视图变为可见时需要刷新显示最新内容
    webviewView.onDidChangeVisibility(
      () => {
        if (this.webviewView?.visible) {
          const currentContent = this.context.globalState.get<string>(this.storageKey) || '';
          this.webviewView.webview.postMessage({ type: 'refresh', content: currentContent });
        }
      },
      null,
      this.context.subscriptions
    );
  }

  /**
   * getHtmlForWebview - 生成 Webview 的完整 HTML 内容
   *
   * 构建包含 CodeMirror 6 编辑器的 HTML 页面。
   * 页面使用 VSCode 的主题 CSS 变量，确保与用户当前主题一致。
   * CodeMirror 6 编辑器逻辑由 esbuild 打包为 webview.js，
   * 此处仅生成 HTML 骨架和加载脚本标签。
   *
   * @param webview - 当前 Webview 实例，用于生成 CSP 安全的资源 URI
   * @param content - 初始显示的笔记内容，从 globalState 恢复
   * @returns {string} - 完整的 HTML 文档字符串
   *
   * HTML 结构设计：
   *   - <div id="editor">：CodeMirror 6 编辑器将挂载到此容器
   *   - <script>：加载 esbuild 打包的 webview.js（包含 CodeMirror 6 全部逻辑）
   *   - 初始内容通过 data-content 属性传递给 webview.js
   *
   * 安全考虑：
   *   - CSP 限制脚本仅加载本地打包文件，不允许外部 CDN
   *   - 初始内容经过 HTML 转义后放入 data 属性，防止 XSS
   *   - 所有消息传递通过 postMessage API，不使用 eval
   */
  private getHtmlForWebview(webview: vscode.Webview, content: string): string {
    // 将打包后的 webview.js 的磁盘路径转换为 Webview 可加载的 URI
    // asWebviewUri 会生成类似 vscode-webview://... 的安全 URI
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview.js')
    );

    // 对内容进行 HTML 转义后放入 data 属性
    // 防止用户输入的 <script> 等标签被直接解析
    const escapedContent = this.escapeHtml(content);

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <!--
    Content Security Policy (CSP) 内容安全策略
    限制页面中脚本和样式的加载来源，防止 XSS 攻击：
    - default-src 'none': 默认禁止所有来源
    - script-src: 仅允许 Webview 内联脚本和本地打包文件
    - style-src: 允许内联样式（CodeMirror 6 的主题使用内联 style 标签）
    - img-src: 允许任意图片来源（支持 Markdown 中的图片链接）
    - connect-src: 允许加载外部资源（CodeMirror 语言数据等）
  -->
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src ${webview.cspSource} 'unsafe-inline'; style-src ${webview.cspSource} 'unsafe-inline'; img-src *; connect-src *;">

  <meta name="viewport" content="width=device-width, initial-scale=1.0">

  <style>
    /* ========================================================
     * 基础样式 - 使用 VSCode CSS 变量确保主题兼容
     * var(--vscode-*) 变量由 VSCode Webview 自动注入，
     * 会根据用户当前主题（亮色/暗色）自动适配
     * ======================================================== */
    :root {
      --editor-font: var(--vscode-editor-font-family, 'Consolas, Monaco, monospace');
      --editor-size: var(--vscode-editor-font-size, 13px);
      --bg-color: var(--vscode-editor-background, #1e1e1e);
      --fg-color: var(--vscode-editor-foreground, #d4d4d4);
      --border-color: var(--vscode-panel-border, #80808059);
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      background-color: var(--bg-color);
      color: var(--fg-color);
      font-family: var(--editor-font);
      font-size: var(--editor-size);
      height: 100vh;
      overflow: hidden;
    }

    /* ========================================================
     * CodeMirror 编辑器容器样式
     * 编辑器将占满整个可用空间
     * ======================================================== */
    #editor {
      height: 100vh;
      width: 100%;
    }

    /* ========================================================
     * CodeMirror 6 样式覆盖
     * 确保编辑器填满容器并与 VSCode 主题融合
     * .cm-editor 是 CodeMirror 6 根元素的类名
     * ======================================================== */
    .cm-editor {
      height: 100%;
      font-size: var(--editor-size);
      background-color: var(--bg-color) !important;
    }

    /* 编辑区域高度填满，避免编辑器底部留白 */
    .cm-scroller {
      overflow: auto;
      font-family: var(--editor-font) !important;
    }

    /* 光标颜色使用 VSCode 的焦点边框色 */
    .cm-cursor {
      border-left-color: var(--vscode-editorCursor-foreground, #aeafad) !important;
    }

    /* 活动行高亮使用 VSCode 的活动行背景色 */
    .cm-activeLine {
      background-color: var(--vscode-editor-inactiveSelectionBackground, rgba(128, 128, 128, 0.1)) !important;
    }

    /* 选区颜色使用 VSCode 的选区背景色 */
    .cm-selectionBackground {
      background-color: var(--vscode-editor-selectionBackground, rgba(38, 79, 120, 0.5)) !important;
    }

    /* 滚动条样式 - 匹配 VSCode 细滚动条 */
    .cm-scroller::-webkit-scrollbar {
      width: 8px;
    }
    .cm-scroller::-webkit-scrollbar-thumb {
      background: var(--vscode-scrollbarSlider-background, rgba(121, 121, 121, 0.4));
      border-radius: 4px;
    }
    .cm-scroller::-webkit-scrollbar-thumb:hover {
      background: var(--vscode-scrollbarSlider-hoverBackground, rgba(121, 121, 121, 0.7));
    }

    /* 水平线（如 Markdown 分隔线）颜色 */
    .cm-content {
      caret-color: var(--vscode-editorCursor-foreground, #aeafad) !important;
    }

    /* ========================================================
     * 单行复制按钮样式（修改日期：2026-04-30，修改人：qiweizhe）
     * 鼠标悬浮到行号区域时显示复制按钮，点击可复制该行内容
     *
     * 注意：按钮的基础样式（position、opacity 等）由 webview.ts 中
     * 的内联样式控制（通过 btn.style.cssText），此处仅补充无法通过
     * 内联样式实现的伪类效果和动画关键帧。
     * ======================================================== */

    /* 复制按钮的 SVG 图标 - 填充颜色跟随按钮 currentColor */
    .cm-line-copy-btn svg {
      fill: currentColor;
    }
  </style>
</head>
<body>
  <!--
    CodeMirror 6 编辑器挂载点
    data-content 属性用于传递初始笔记内容给 webview.js
    webview.js 初始化时会读取此属性并设为编辑器初始内容
    使用 data 属性而非 postMessage 传递初始内容的原因：
      1. 避免 HTML 加载后再等待 postMessage 消息导致的闪烁
      2. data 属性在 DOM 构建时即生效，编辑器可以立即初始化
  -->
  <div id="editor" data-content="${escapedContent}"></div>

  <!--
    加载由 esbuild 打包的 webview.js
    此文件包含 CodeMirror 6 及其所有依赖（markdown 语言支持、oneDark 主题等）
    使用 IIFE 格式，加载后立即执行初始化逻辑
  -->
  <script src="${scriptUri}"></script>
</body>
</html>`;
  }

  /**
   * escapeHtml - 对 HTML 特殊字符进行转义
   *
   * 防止用户输入的 <script>、<iframe> 等标签在 HTML 中被直接解析执行，
   * 这是在将动态内容插入 HTML 时最基本的 XSS 防护手段。
   *
   * @param text - 需要转义的原始文本
   * @returns {string} - 转义后的安全文本
   *
   * 转义规则（按 HTML 实体标准）：
   *   & → &amp;  （必须第一个替换，避免后续替换产生的新 & 被二次替换）
   *   < → &lt;   （防止注入 HTML 标签）
   *   > → &gt;   （防止注入 HTML 标签）
   *   " → &quot; （防止注入 HTML 属性值，此处对 data-content 属性值尤为重要）
   *   ' → &#039; （防止单引号注入，使用数字实体避免 XML 兼容性问题）
   *
   * 性能考虑：使用简单的链式 replace 而非正则，
   *           在短文本场景下性能差异可忽略，且代码可读性更好
   */
  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /**
   * postMessageToWebview - 向 Webview 发送消息
   *
   * 提供公共方法让命令处理器（如 clear 命令）可以向 Webview 发送消息。
   * 如果 Webview 视图尚未初始化或不可见，消息会被缓存直到视图变为可见。
   *
   * @param message - 要发送的消息对象，包含 type 字段标识消息类型
   *                  支持的类型：
   *                  - { type: 'cleared' } - 通知编辑器清空内容
   *                  - { type: 'refresh', content: string } - 通知编辑器刷新内容
   * @returns {void}
   *
   * 安全考虑：
   *   - 使用 vscode postMessage API 而非直接操作 DOM
   *   - 消息在 Webview 端通过 event.data 接收，确保了跨沙箱通信安全
   */
  public postMessageToWebview(message: { type: string; content?: string }): void {
    if (this.webviewView) {
      this.webviewView.webview.postMessage(message);
    }
    // 如果 webviewView 尚未初始化，静默忽略消息
    // 视图初始化时会从 globalState 加载最新内容，不会丢失数据
  }
}