/**
 * ============================================================================
 * 文件：webview.ts
 * 修改日期：2026-04-30
 * 修改人：qiweizhe
 * 修改目的：新增行悬停复制按钮功能；在编辑器行号旁显示复制图标，点击可复制行内容
 * 主要功能：
 *   1. 初始化 CodeMirror 6 编辑器实例，配置 Markdown 语言支持
 *   2. 应用 oneDark 主题，在编辑态对 Markdown 语法元素着色
 *   3. 启用自动换行（lineWrapping），长文本无需横向滚动
 *   4. 监听编辑器内容变更，500ms 防抖后通知扩展主进程保存
 *   5. 监听来自扩展的消息（cleared/refresh/copyLineResult），同步编辑器内容
 *   6. 行悬停复制按钮：鼠标悬停在行号区域时显示复制图标，
 *     点击复制整行内容至剪贴板，并显示"已复制"提示
 * 项目角色：作为 Webview 端的核心脚本，由 esbuild 打包为 IIFE 格式，
 *           在 Webview HTML 中通过 <script> 标签加载执行
 *
 * 关键设计决策：
 *   - 使用 CodeMirror 6 而非 textarea + marked.js 方案，
 *     因为 CM6 原生支持 Markdown 编辑态语法高亮，无需预览模式
 *   - 500ms 防抖延迟避免频繁写入 globalState 造成 I/O 压力
 *   - 初始内容从 data-content 属性读取，避免 postMessage 延迟导致的闪烁
 *   - 行复制按钮采用直接 DOM 方式（非 Decoration API），
 *     避免在每行都创建 Decoration 带来的性能开销，
 *     使用事件委托和单例浮动按钮实现更轻量的交互
 * ============================================================================
 */

// ============================================================================
// CodeMirror 6 核心模块导入
// ============================================================================
// EditorView - 编辑器视图类，负责 DOM 渲染和用户交互
// EditorState - 编辑器状态类，存储文档内容和配置
import { EditorView, basicSetup } from 'codemirror';

// EditorState - 编辑器状态类，存储文档内容和配置
// 从 @codemirror/state 包导入，因为 codemirror 包不再直接导出 EditorState
import { EditorState } from '@codemirror/state';

/**
 * 声明 VSCode Webview 全局 API
 *
 * acquireVsCodeApi 是 VSCode 在 Webview iframe 中注入的全局函数，
 * 用于获取与扩展主进程通信的 API 对象。
 * 此函数只能在每个 Webview 中调用一次，返回的对象包含：
 *   - postMessage(msg): 向扩展主进程发送消息
 *   - getState(): 获取 Webview 状态
 *   - setState(state): 设置 Webview 状态
 *
 * 此处声明全局类型以消除 TypeScript 编译错误，
 * 因为 @types/vscode 不包含 Webview 端的全局类型定义
 */
declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

// markdown - Markdown 语言支持扩展
// 提供 Markdown 语法解析和语法高亮标签（标题、加粗、代码块等）
import { markdown } from '@codemirror/lang-markdown';

// languages - 代码块内嵌语言支持
// 使 Markdown 中的 ```code blocks``` 可以语法高亮对应的编程语言
import { languages } from '@codemirror/language-data';

// oneDark - CodeMirror 6 内置的 One Dark 主题
// 在暗色背景下对 Markdown 语素进行差异化着色（标题、加粗、代码等不同颜色）
import { oneDark } from '@codemirror/theme-one-dark';

// ============================================================================
// 常量定义
// ============================================================================

/**
 * DEBOUNCE_DELAY - 自动保存防抖延迟时间（毫秒）
 *
 * 选择 500ms 的原因：
 *   1. 满足规格要求（spec 中明确指定 500ms）
 *   2. 经验值：用户连续输入时的合理停顿间隔，
 *      既保证数据安全（不会丢失太多内容），又不影响编辑流畅度
 *   3. 比 300ms 更保守，减少磁盘 I/O 频率，适合低性能设备
 */
const DEBOUNCE_DELAY = 500;

// ============================================================================
// 全局变量
// ============================================================================

/**
 * debounceTimer - 防抖计时器 ID
 * 类型：ReturnType<typeof setTimeout> | null
 * 用途：存储当前防抖定时器的引用，以便在新的输入时取消旧的计时器
 * 初始值：null（无待处理的计时器）
 */
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * editor - CodeMirror 6 编辑器实例
 * 类型：EditorView
 * 用途：全局引用编辑器实例，以便在消息处理中操作编辑器内容
 * 生命周期：自初始化后一直存在直到页面卸载
 */
let editor: EditorView;

/**
 * vscodeApi - VSCode Webview API 实例
 * 类型：{ postMessage: (msg: unknown) => void }
 * 用途：向扩展主进程发送消息
 * 注意：acquireVsCodeApi() 在每个 Webview 中只能调用一次，
 *       后续调用会抛出异常，因此必须在全局缓存
 */
const vscodeApi = acquireVsCodeApi();

// ============================================================================
// 初始化函数
// ============================================================================

/**
 * initEditor - 初始化 CodeMirror 6 编辑器
 *
 * 从 DOM 读取初始内容和挂载点，创建配置好的编辑器实例。
 * 编辑器支持 Markdown 语法高亮、自动换行和 oneDark 主题。
 *
 * @returns {void}
 *
 * 配置项说明：
 *   - basicSetup: 包含行号、括号匹配、高亮选择等基础功能
 *   - markdown(): Markdown 语言支持，languages 参数启用代码块语言高亮
 *   - EditorView.lineWrapping: 自动换行扩展
 *   - oneDark: 暗色主题，对 Markdown 语素进行差异化着色
 *   - EditorView.updateListener: 内容变更监听器，触发防抖保存
 *
 * 初始内容来源：
 *   优先从 #editor 元素的 data-content 属性读取，
 *   因为 data-content 在 HTML 构建时由 notesViewProvider.ts 设置，
 *   无需等待 postMessage 消息，避免页面加载时的空白闪烁
 */
function initEditor(): void {
  // 获取编辑器挂载点 DOM 元素
  const editorElement = document.getElementById('editor');
  if (!editorElement) {
    console.error('[webview] 未找到 #editor 元素，无法初始化编辑器');
    return;
  }

  // 从 data-content 属性读取初始笔记内容
  // data-content 由 notesViewProvider.ts 在生成 HTML 时设置
  // 已经过 HTML 转义，此处读取属性值时浏览器会自动反转义
  const initialContent = editorElement.getAttribute('data-content') || '';

  // 创建 CodeMirror 6 编辑器实例
  editor = new EditorView({
    // 编辑器状态配置
    state: EditorState.create({
      // 初始文档内容
      doc: initialContent,
      // 扩展列表：配置编辑器的功能和行为
      extensions: [
        // 基础功能集：行号、括号匹配、高亮选择、缩进等
        basicSetup,
        // Markdown 语言支持
        // 支持完整 Markdown 语法：标题(#)、加粗(**)、斜体(*)、
        // 代码块(```)、行内代码(`)、列表(-)、引用(>)等
        // languages 参数启用代码块内的语言检测和高亮
        markdown({ codeLanguages: languages }),
        // 自动换行：长文本在编辑区域边界处换行显示
        // 无需横向滚动，提升窄面板中的编辑体验
        EditorView.lineWrapping,
        // One Dark 主题：暗色背景 + 语素差异化着色
        // 标题：明亮蓝色、加粗：亮粉红色、代码：琥珀色等
        oneDark,
        // 内容变更监听器
        // 每次编辑器内容变化时触发（包括用户输入和程序化修改）
        EditorView.updateListener.of((update) => {
          // 仅当文档内容实际发生变化时触发防抖保存
          // update.docChanged 为 true 表示文档被修改
          if (update.docChanged) {
            // 取消之前未执行的防抖计时器
            // 确保只在用户停止输入 500ms 后才执行保存
            if (debounceTimer !== null) {
              clearTimeout(debounceTimer);
            }
            // 设置新的防抖计时器
            debounceTimer = setTimeout(() => {
              // 获取编辑器当前完整文档内容
              const content = editor.state.doc.toString();
              // 通过 postMessage 通知扩展主进程保存内容
              vscodeApi.postMessage({
                type: 'update',
                content: content,
              });
              // 重置计时器引用
              debounceTimer = null;
            }, DEBOUNCE_DELAY);
          }
        }),
      ],
    }),
    // 编辑器挂载的父 DOM 元素
    parent: editorElement,
  });

  // 初始化行悬停复制按钮功能
  // 在编辑器实例创建完成后调用，因为需要依赖 editor.dom 元素
  initLineCopyButton();
}

// ============================================================================
// 行悬停复制按钮功能
// ============================================================================

/**
 * copyButtonEl - 行复制按钮的 DOM 元素引用
 *
 * 类型：HTMLDivElement | null
 * 用途：缓存浮动复制按钮元素，避免每次鼠标移动时重复创建
 * 生命周期：首次使用时创建，之后复用，鼠标离开行号区域时隐藏
 * 初始值：null（尚未创建）
 */
let copyButtonEl: HTMLDivElement | null = null;

/**
 * copyTooltipEl - "已复制"提示气泡的 DOM 元素引用
 *
 * 类型：HTMLDivElement | null
 * 用途：缓存提示气泡元素，在用户点击复制按钮后短暂显示
 * 生命周期：首次使用时创建，1.5 秒后自动淡出并隐藏
 * 初始值：null（尚未创建）
 */
let copyTooltipEl: HTMLDivElement | null = null;

/**
 * tooltipHideTimer - 提示气泡隐藏计时器 ID
 *
 * 类型：ReturnType<typeof setTimeout> | null
 * 用途：存储当前提示气泡的隐藏计时器引用，
 *       在用户快速连续点击不同行的复制按钮时，
 *       取消前一个计时器避免过早隐藏新的提示
 * 初始值：null（无待处理的计时器）
 */
let tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * currentHoveredLineNumber - 当前鼠标悬停对应的行号
 *
 * 类型：number | null
 * 用途：记录当前复制按钮关联的行号，
 *       避免在同一行上重复触发按钮定位逻辑
 * 初始值：null（未悬停在任何行上）
 */
let currentHoveredLineNumber: number | null = null;

/**
 * getOrCreateCopyButton - 获取或创建复制按钮元素
 *
 * 采用懒创建单例模式：首次调用时创建 DOM 元素并插入到编辑器容器中，
 * 后续调用直接返回已创建的元素，避免重复创建带来的性能开销。
 *
 * @returns {HTMLDivElement} 复制按钮的 DOM 元素引用
 *
 * 按钮样式说明：
 *   - 使用 SVG 图标（剪贴板图标），视觉语义清晰
 *   - 固定尺寸 20x20px，比行号文字更醒目
 *   - 靠右定位覆盖在行号之上，增加阴影使图标更突出
 *   - cursor: pointer 提示可点击
 *   - position: absolute 通过 JS 动态调整位置
 *   - z-index: 10 确保按钮在编辑器内容之上
 *   - 默认 opacity: 0.9 显示，通过 CSS transition 平滑显示/隐藏
 *   - filter: drop-shadow 增加发光阴影，使图标在任何背景色下都清晰可见
 */
function getOrCreateCopyButton(): HTMLDivElement {
  if (copyButtonEl) {
    return copyButtonEl;
  }

  // 创建按钮容器 div
  const btn = document.createElement('div');
  btn.className = 'cm-line-copy-btn';
  btn.title = '复制该行内容';
  btn.style.cssText = [
    'position: absolute',
    'z-index: 10',
    // 按钮尺寸 20x20，比行号文字更醒目
    'width: 20px',
    'height: 20px',
    'cursor: pointer',
    'opacity: 0',
    'transition: opacity 0.15s linear',
    'display: flex',
    'align-items: center',
    'justify-content: center',
    'border-radius: 3px',
    // 不透明深色背景，覆盖行号，提供清晰的点击区域
    'background: #374151',
    // 增加阴影使图标更突出明显，不受暗色/亮色主题影响
    'filter: drop-shadow(1px 1px 2px rgba(0, 0, 0, 0.7))',
  ].join(';');

  // 创建剪贴板 SVG 图标
  // 修改日期 2026-04-30：SVG 尺寸从 14x14 放大到 16x16
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.style.cssText = 'pointer-events: none;';

  // SVG 图标路径：
  // 左侧矩形表示剪贴板板体
  const rectPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  rectPath.setAttribute('d', 'M4 1.5H3.5V2V13V13.5H4H8H8.5V13V2V1.5H8H4ZM5 3H7V12H5V3Z');
  rectPath.setAttribute('fill', 'currentColor');

  // 右侧矩形表示剪贴板上的纸张
  const rectPath2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  rectPath2.setAttribute('d', 'M8.5 3.5H9H12H12.5V4V13V13.5H12H10H9.5V14H10H12H13.5V13V4V2.5H12H9H8.5V3.5ZM11 12H10V5H11V12Z');
  rectPath2.setAttribute('fill', 'currentColor');

  svg.appendChild(rectPath);
  svg.appendChild(rectPath2);
  btn.appendChild(svg);

  // hover 效果：鼠标进入按钮时变亮背景和增强阴影
  btn.addEventListener('mouseenter', () => {
    btn.style.opacity = '1';
    btn.style.background = '#4b5563';
    btn.style.filter = 'drop-shadow(1px 1px 3px rgba(0, 0, 0, 0.9))';
  });
  // hover 效果：鼠标离开按钮时恢复默认背景
  btn.addEventListener('mouseleave', () => {
    btn.style.background = '#374151';
    btn.style.filter = 'drop-shadow(1px 1px 2px rgba(0, 0, 0, 0.7))';
  });

  // 将按钮添加到编辑器的 DOM 容器中
  editor.dom.appendChild(btn);
  copyButtonEl = btn;

  return btn;
}

/**
 * getOrCreateTooltip - 获取或创建"已复制"提示气泡元素
 *
 * 采用懒创建单例模式：首次调用时创建气泡 DOM 元素并插入到编辑器容器中，
 * 后续调用直接返回已创建的元素。
 *
 * @returns {HTMLDivElement} 提示气泡的 DOM 元素引用
 *
 * 气泡样式说明：
 *   - 绿色半透明背景 (#28a745) 配白色文字
 *   - 圆角边框，小字号 (11px) 不干扰编辑
 *   - position: absolute 通过 JS 动态定位到按钮附近
 *   - z-index: 20 确保在复制按钮之上
 *   - 默认 opacity: 0 隐藏，通过 CSS transition 淡入淡出
 *   - pointer-events: none 不阻挡下方元素的交互
 */
function getOrCreateTooltip(): HTMLDivElement {
  if (copyTooltipEl) {
    return copyTooltipEl;
  }

  // 创建提示气泡容器 div
  const tooltip = document.createElement('div');
  tooltip.className = 'cm-line-copy-tooltip';
  tooltip.textContent = '已复制';
  tooltip.style.cssText = [
    'position: absolute',
    'z-index: 20',
    // 字体与编辑器保持一致
    'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    'font-size: 11px',
    'color: #ffffff',
    // 绿色半透明背景，传达"成功"语义
    'background: rgba(40, 167, 69, 0.9)',
    'padding: 2px 6px',
    'border-radius: 3px',
    // 默认隐藏，通过 opacity 过渡实现淡入淡出效果
    'opacity: 0',
    'transition: opacity 0.3s ease',
    // 禁止鼠标事件，避免提示气泡遮挡其他交互
    'pointer-events: none',
    // 文字不换行，保持提示简洁
    'white-space: nowrap',
  ].join(';');

  // 将气泡添加到编辑器的 DOM 容器中
  editor.dom.appendChild(tooltip);
  copyTooltipEl = tooltip;

  return tooltip;
}

/**
 * showCopyButton - 在指定行号旁显示复制按钮
 *
 * 根据行号找到对应的行号 DOM 元素（.cm-gutterElement），
 * 计算按钮的绝对位置并将其定位到行号右侧。
 * 如果该行为空行（仅包含空白字符），则不显示按钮。
 *
 * @param {number} lineNumber - 要显示复制按钮的行号（从 1 开始计数）
 * @returns {void}
 *
 * 定位逻辑：
 *   1. 通过编辑器 DOM 查找包含指定行号的 .cm-gutterElement 元素
 *   2. 使用 getBoundingClientRect() 计算按钮的精确位置
 *   3. 将按钮靠右定位在行号元素上方，覆盖行号数字
 *   4. 如果找不到对应行号元素，则隐藏按钮
 *
 * 空行判断：
 *   通过 editor.state.doc.line(lineNumber).text.trim() 获取行内容，
 *   如果去除空白后为空字符串，则不显示复制按钮
 */
function showCopyButton(lineNumber: number): void {
  const btn = getOrCreateCopyButton();

  // 获取指定行的文本内容
  const line = editor.state.doc.line(lineNumber);
  const lineText = line.text.trim();
  // 空行不显示复制按钮，因为复制空白内容没有实用价值
  if (lineText === '') {
    btn.style.opacity = '0';
    currentHoveredLineNumber = null;
    return;
  }

  // 在编辑器的行号区域中查找对应行的行号元素
  // 使用 .cm-activeLineGutter 选择器定位当前活跃行，
  // 或通过 .cm-gutter.cm-lineNumbers 中的 .cm-gutterElement 遍历查找
  let targetGutterEl: Element | null = null;

  // 方式1：尝试通过 .cm-activeLineGutter 选择器查找当前活跃行的行号元素
  const activeGutter = editor.dom.querySelector('.cm-gutter.cm-lineNumbers .cm-activeLineGutter');
  if (activeGutter) {
    const activeLineNum = parseInt(activeGutter.textContent || '', 10);
    if (activeLineNum === lineNumber) {
      targetGutterEl = activeGutter;
    }
  }

  // 方式2：如果 .cm-activeLineGutter 不匹配，回退到遍历查找
  if (!targetGutterEl) {
    const gutterElements = editor.dom.querySelectorAll(
      '.cm-gutter.cm-lineNumbers .cm-gutterElement'
    );
    for (const el of Array.from(gutterElements)) {
      const num = parseInt(el.textContent || '', 10);
      if (num === lineNumber) {
        targetGutterEl = el;
        break;
      }
    }
  }

  // 如果找不到对应的行号元素，隐藏按钮并返回
  if (!targetGutterEl) {
    btn.style.opacity = '0';
    currentHoveredLineNumber = null;
    return;
  }

  // 使用 getBoundingClientRect 计算按钮相对于编辑器容器的位置
  // 按钮靠右覆盖于行号之上：定位在行号元素的右边缘
  const editorRect = editor.dom.getBoundingClientRect();
  const gutterRect = targetGutterEl.getBoundingClientRect();

  // 靠右定位：按钮右边缘与行号区域右边缘对齐，向左偏移按钮宽度
  btn.style.left = `${gutterRect.right - editorRect.left - 20}px`;
  btn.style.top = `${gutterRect.top - editorRect.top + (gutterRect.height - 20) / 2}px`;
  // 显示按钮（opacity 通过 CSS transition 平滑过渡）
  btn.style.opacity = '0.9';

  // 更新当前悬停行号，用于避免同一行上的重复定位
  currentHoveredLineNumber = lineNumber;
}

/**
 * hideCopyButton - 隐藏复制按钮
 *
 * 将按钮的 opacity 设为 0，通过 CSS transition 实现平滑隐藏效果。
 * 同时重置当前悬停行号为 null，表示不再关联任何行。
 *
 * @returns {void}
 */
function hideCopyButton(): void {
  if (copyButtonEl) {
    // 通过 opacity 过渡平滑隐藏，而非 display:none
    // 这样可以保留 DOM 元素，避免重复创建的开销
    copyButtonEl.style.opacity = '0';
  }
  // 重置悬停行号，确保下次悬停时重新计算位置
  currentHoveredLineNumber = null;
}

/**
 * showCopyTooltip - 在复制按钮附近显示"已复制"提示气泡
 *
 * 在用户点击复制按钮后调用，在按钮右上方显示绿色提示气泡，
 * 1.5 秒后自动淡出隐藏。
 *
 * @returns {void}
 *
 * 定位逻辑：
 *   1. 获取复制按钮的位置信息
 *   2. 将气泡定位在按钮的右上方（上方偏移 20px，左对齐）
 *   3. 先设置 opacity: 1 使气泡可见
 *   4. 1.5 秒后将 opacity 设为 0 触发淡出动画
 *
 * 定时器处理：
 *   每次调用时取消前一个隐藏计时器（tooltipHideTimer），
 *   避免用户快速连续点击时新气泡被旧计时器过早隐藏
 */
function showCopyTooltip(): void {
  const tooltip = getOrCreateTooltip();
  const btn = getOrCreateCopyButton();

  // 取消前一个隐藏计时器
  // 场景：用户在 1.5 秒内连续点击不同行的复制按钮，
  // 此时前一个计时器仍指向旧气泡，取消它避免新气泡被旧计时器隐藏
  if (tooltipHideTimer !== null) {
    clearTimeout(tooltipHideTimer);
    tooltipHideTimer = null;
  }

  // 获取按钮的位置信息，用于计算气泡位置
  const btnRect = btn.getBoundingClientRect();
  const editorRect = editor.dom.getBoundingClientRect();

  // 将气泡定位在按钮的右上方
  // left: 按钮左边缘 - 编辑器左偏移（与按钮左对齐）
  // top: 按钮顶边缘 - 编辑器顶偏移 - 20px（上移 20px 显示在按钮上方）
  tooltip.style.left = `${btnRect.left - editorRect.left}px`;
  tooltip.style.top = `${btnRect.top - editorRect.top - 20}px`;

  // 显示气泡（opacity 过渡实现淡入效果）
  tooltip.style.opacity = '1';

  // 设置 1.5 秒后淡出隐藏的计时器
  tooltipHideTimer = setTimeout(() => {
    // 淡出隐藏气泡
    tooltip.style.opacity = '0';
    // 重置计时器引用
    tooltipHideTimer = null;
  }, 1500);
}

/**
 * handleCopyButtonClick - 处理复制按钮点击事件
 *
 * 根据当前悬停的行号获取行内容，通过 postMessage 发送给扩展主进程，
 * 并在按钮附近显示"已复制"提示气泡。
 *
 * @returns {void}
 *
 * 处理流程：
 *   1. 检查 currentHoveredLineNumber 是否有效
 *   2. 从编辑器状态获取对应行的文本内容
 *   3. 去除行尾空白字符（保留行首缩进）
 *   4. 通过 vscodeApi.postMessage 发送 copyLine 消息
 *   5. 调用 showCopyTooltip() 显示"已复制"提示
 *
 * 注意事项：
 *   - 此函数不修改编辑器内容或光标位置
 *   - 行号从 1 开始计数，与 CodeMirror 一致
 *   - trimEnd() 去除行尾空白但保留行首缩进，
 *     因为行首缩进是 Markdown 语法的一部分（如嵌套列表）
 */
function handleCopyButtonClick(): void {
  // 如果当前没有悬停行号，说明按钮状态异常，忽略点击
  if (currentHoveredLineNumber === null) {
    return;
  }

  // 根据行号从编辑器状态获取行对象
  // editor.state.doc.line() 返回指定行的信息和文本
  const line = editor.state.doc.line(currentHoveredLineNumber);

  // 去除行尾空白（保留行首空白/缩进）
  // 行首缩进在 Markdown 中有意义（如嵌套列表、代码块），
  // 所以只去除行尾空白
  const trimmedText = line.text.trimEnd();

  // 通过 postMessage 将行内容发送给扩展主进程
  // 扩展主进程负责实际的剪贴板写入操作
  vscodeApi.postMessage({
    type: 'copyLine',
    content: trimmedText,
  });

  // 显示"已复制"提示气泡
  showCopyTooltip();
}

/**
 * initLineCopyButton - 初始化行悬停复制按钮功能
 *
 * 在编辑器容器上设置事件监听器，实现以下交互逻辑：
 *   1. mousemove: 鼠标在编辑器任意位置移动时，根据 Y 坐标计算行号并显示复制按钮
 *   2. mouseleave: 当鼠标离开编辑器容器时，隐藏复制按钮
 *   3. click: 当点击复制按钮时，复制行内容并显示提示
 *
 * 本函数使用事件委托模式，在编辑器根元素上监听事件，
 * 避免在每个行号元素上绑定事件处理器，提升性能。
 *
 * @returns {void}
 *
 * 事件处理策略：
 *   - mousemove: 使用 CodeMirror 的 lineBlockAtHeight API 根据鼠标 Y 坐标
 *     计算行号，整个编辑器宽度范围均可触发（不限于行号区域）
 *   - mouseleave: 直接隐藏按钮，无需额外判断
 *   - click: 检查点击目标是否为复制按钮本身（.cm-line-copy-btn），
 *     避免误触其他编辑器交互
 *
 * 触发区域说明：
 *   鼠标悬浮在 gutter 区域（.cm-gutters）内的任意位置时触发，
 *   包括行号数字部分和 .cm-foldGutter 的空白处。
 *   行号优先从鼠标所在的 .cm-gutterElement 的文本内容解析，
 *   如果鼠标在折叠标记空白处（无数字），则回退到 .cm-activeLineGutter 获取行号。
 *   按钮靠右覆盖于行号之上，不透明背景 + 阴影使其更突出。
 */
function initLineCopyButton(): void {
  // 创建按钮 DOM 元素（不立即显示）
  // 调用此函数确保按钮 DOM 已存在，但 opacity 为 0 不可见
  getOrCreateCopyButton();

  // 监听编辑器容器的 mousemove 事件
  // 触发范围：鼠标悬浮在行号区域的 gutter 部分（包括行号和折叠标记的空白处）
  // 通过 .cm-gutters 内的 .cm-gutterElement 或 .cm-foldGutter 判断
  editor.dom.addEventListener('mousemove', (event: MouseEvent) => {
    const target = event.target as HTMLElement;

    // 检查鼠标是否在复制按钮本身上方，保持当前状态
    if (target.closest('.cm-line-copy-btn')) {
      return;
    }

    // 检查鼠标是否在 gutter 区域内（.cm-gutters 内的任意子元素）
    const isInGutters = target.closest('.cm-gutters');
    if (!isInGutters) {
      hideCopyButton();
      return;
    }

    // 鼠标在 gutter 区域内，需要确定行号
    // 优先通过 .cm-activeLineGutter 获取当前活跃行号
    let lineNumber: number | null = null;

    // 方式1：鼠标直接在行号元素上（.cm-gutterElement 内含数字或 .cm-activeLineGutter）
    const gutterElement = target.closest('.cm-gutterElement');
    if (gutterElement) {
      const num = parseInt(gutterElement.textContent || '', 10);
      if (!isNaN(num) && num >= 1 && num <= editor.state.doc.lines) {
        lineNumber = num;
      }
    }

    // 方式2：鼠标在 .cm-foldGutter 的空白处，但不在含数字的行号元素上
    // 此时通过 .cm-activeLineGutter 获取当前活跃行的行号
    if (lineNumber === null) {
      const activeGutter = editor.dom.querySelector(
        '.cm-gutter.cm-lineNumbers .cm-activeLineGutter'
      );
      if (activeGutter) {
        const num = parseInt(activeGutter.textContent || '', 10);
        if (!isNaN(num) && num >= 1 && num <= editor.state.doc.lines) {
          lineNumber = num;
        }
      }
    }

    // 无法确定行号，隐藏按钮
    if (lineNumber === null) {
      hideCopyButton();
      return;
    }

    // 如果鼠标仍在同一行上，无需重新定位按钮
    if (currentHoveredLineNumber === lineNumber) {
      return;
    }

    // 在新行上显示复制按钮
    showCopyButton(lineNumber);
  });

  // 监听编辑器容器的 mouseleave 事件
  // 鼠标离开编辑器区域时，立即隐藏复制按钮
  editor.dom.addEventListener('mouseleave', () => {
    hideCopyButton();
  });

  // 监听编辑器容器的 click 事件
  // 使用事件委托，只在点击目标为复制按钮时触发复制逻辑
  editor.dom.addEventListener('click', (event: MouseEvent) => {
    const target = event.target as HTMLElement;

    // 检查点击目标是否为复制按钮或其子元素（SVG 图标）
    if (target.closest('.cm-line-copy-btn')) {
      // 阻止事件冒泡，避免触发编辑器的点击处理逻辑
      event.preventDefault();
      event.stopPropagation();

      // 执行复制操作
      handleCopyButtonClick();
    }
  });
}

// ============================================================================
// 消息监听
// ============================================================================

/**
 * 监听来自扩展主进程的消息
 *
 * Webview 运行在独立 iframe 中，通过 window.addEventListener('message', ...)
 * 接收由扩展主进程通过 webview.postMessage() 发送的消息。
 *
 * 支持的消息类型：
 *   - 'cleared': 用户确认清空操作后，重置编辑器内容为空
 *   - 'refresh': 视图重新可见时，从 globalState 同步最新内容到编辑器
 *
 * 注意事项：
 *   - editor.dispatch 会触发 updateListener，但 update.docChanged
 *     仅为程序化修改时也可能为 true，不过由于内容与 globalState 一致，
 *     不会造成数据不一致（保存的消息内容和 globalState 相同）
 *   - 为避免程序化修改触发不必要的保存，refresh 时先取消待处理的防抖计时器
 */
window.addEventListener('message', (event: MessageEvent) => {
  const message = event.data;
  switch (message.type) {
    // 处理 "cleared" 消息：用户确认清空后清空编辑器
    case 'cleared':
      // 取消任何待处理的防抖保存，避免覆盖清空操作
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      // 将编辑器内容替换为空字符串
      editor.dispatch({
        changes: {
          from: 0,
          to: editor.state.doc.length,
          insert: '',
        },
      });
      break;

    // 处理 "refresh" 消息：视图可见时同步最新内容
    case 'refresh':
      if (message.content !== undefined) {
        // 取消待处理的防抖计时器，避免旧内容覆盖新内容
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        // 替换编辑器全部内容为扩展主进程传来的最新内容
        editor.dispatch({
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: message.content,
          },
        });
      }
      break;

    // 处理 "copyLineResult" 消息：行复制操作的结果反馈
    // 当扩展主进程完成剪贴板写入后，发送此消息通知 Webview
    // 目前主要的用户反馈已通过本地 DOM tooltip（"已复制"提示气泡）实现，
    // 此消息处理分支作为扩展侧确认的备用通道，
    // 未来可用于处理复制失败的错误提示等场景
    case 'copyLineResult':
      // 预留：可根据 message.success 字段判断复制是否成功
      // 成功时无需额外操作（本地 tooltip 已提供反馈）
      // 失败时可在控制台输出警告或显示错误提示
      if (message.success === false) {
        console.warn('[webview] 行复制失败:', message.error);
      }
      break;
  }
});

// ============================================================================
// 启动初始化
// ============================================================================

// DOM 加载完成后立即初始化编辑器
// 使用 DOMContentLoaded 事件确保 #editor 元素已存在于 DOM 中
// 这是在 <script> 标签位于 <body> 底部时的安全保障措施
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initEditor);
} else {
  // 如果脚本在 DOM 已就绪后加载（不太可能但做兜底处理）
  initEditor();
}