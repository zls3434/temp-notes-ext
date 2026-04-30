/**
 * ============================================================================
 * 文件：extension.ts
 * 修改日期：2026-04-30
 * 修改人：zls3434
 * 修改目的：重写扩展入口，实现项目隔离存储、命令注册及 WebviewViewProvider 注册
 * 主要功能：
 *   1. 根据工作区路径生成项目隔离的 globalState 存储键名
 *   2. 注册 WebviewViewProvider，在侧边栏资源管理器下方渲染笔记视图
 *   3. 注册"快速复制"命令：从 globalState 读取内容写入剪贴板
 *   4. 注册"一键清空"命令：模态确认后清空 globalState 并通知 webview
 * 项目角色：作为扩展的唯一入口文件，VSCode 激活扩展时调用 activate()，
 *           退出时调用 deactivate()，是整个扩展功能链的起点
 *
 * 关键设计决策：
 *   - 存储键名格式为 `tempNotes:{workspacePath}`，确保不同项目的笔记完全隔离
 *   - 无工作区时（未打开文件夹）使用 fallback 键名 `tempNotes:default`
 *   - 移除了预览模式，仅保留 Markdown 编辑态语法高亮（由 webview 端 CodeMirror 6 实现）
 * ============================================================================
 */

import * as vscode from 'vscode';
import { TempNotesViewProvider } from './notesViewProvider';

/**
 * getStorageKey - 根据当前工作区路径生成项目隔离的 globalState 存储键名
 *
 * 通过将工作区根路径嵌入键名，实现不同项目的笔记数据完全隔离。
 * 例如：项目 A（路径 /home/user/projectA）使用键名 `tempNotes:/home/user/projectA`，
 *       项目 B（路径 /home/user/projectB）使用键名 `tempNotes:/home/user/projectB`，
 *       两者互不干扰。
 *
 * @returns {string} 格式为 `tempNotes:{workspacePath}` 的存储键名
 *                   如果没有打开工作区，返回 `tempNotes:default` 作为兜底
 *
 * 设计考虑：
 *   - 使用 workspaceFolders[0] 获取第一个工作区文件夹路径，
 *     适用于单工作区和多工作区场景
 *   - 路径直接作为键名后缀，因为文件系统路径本身具有唯一性
 *   - 无工作区时使用 `default` 而非空字符串，避免键名格式异常
 */
function getStorageKey(): string {
  // 获取第一个工作区文件夹的文件系统路径
  // workspaceFolders 可能为 undefined（未打开文件夹时）
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'default';
  return `tempNotes:${workspacePath}`;
}

/**
 * activate - 扩展激活入口函数
 *
 * 当 VSCode 检测到 activationEvents 中定义的事件（onView:tempNotesView）触发时，
 * 调用此函数初始化扩展的所有功能。
 *
 * @param context - VSCode 扩展上下文
 *                  提供 globalState 持久化存储和 subscriptions 资源管理
 * @returns {void}
 *
 * 初始化流程：
 *   1. 生成项目隔离的存储键名 → 2. 创建 WebviewViewProvider →
 *   3. 注册 Provider → 4. 注册"快速复制"命令 → 5. 注册"一键清空"命令
 *
 * 性能考虑：
 *   - 所有注册操作都是轻量的（仅声明映射，不含阻塞 I/O）
 *   - WebviewViewProvider 的 resolveWebviewView 在视图首次可见时才被调用
 *   - 命令注册只建立映射，不执行实际逻辑
 */
export function activate(context: vscode.ExtensionContext): void {

  // 步骤 1：生成项目隔离的存储键名
  // 键名格式：tempNotes:/path/to/workspace 或 tempNotes:default
  const storageKey = getStorageKey();

  // 步骤 2：创建 WebviewViewProvider 实例
  // 注入 context 和 storageKey，Provider 通过这两个参数实现
  // 持久化存储和项目隔离
  const notesProvider = new TempNotesViewProvider(context, storageKey);

  // 步骤 3：注册 WebviewViewProvider
  // 参数说明：
  //   'tempNotesView' - 视图 ID，需与 package.json 中 contributes.views 的 ID 一致
  //   notesProvider - 实现 WebviewViewProvider 接口的提供者实例
  // 返回值为 Disposable，注册到 subscriptions 确保扩展停用时自动释放
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      'tempNotesView',
      notesProvider
    )
  );

  // 步骤 4：注册"快速复制"命令
  // 用户可通过命令面板或视图标题栏按钮触发
  // 命令 ID 'tempNotes.copy' 需与 package.json 中 contributes.commands 的 ID 一致
  context.subscriptions.push(
    vscode.commands.registerCommand('tempNotes.copy', () => {
      // 从 globalState 读取当前项目的笔记内容
      // 不直接从 webview DOM 读取，因为 webview 运行在独立 iframe 中，
      // 扩展主进程无法直接访问 DOM
      const content = context.globalState.get<string>(storageKey) || '';

      // 边界情况：笔记为空时告知用户，无需复制空内容
      if (!content.trim()) {
        vscode.window.showWarningMessage('临时笔记: 当前没有内容可复制');
        return;
      }

      // 将笔记内容写入系统剪贴板
      // 使用 vscode.env.clipboard.writeText 是跨平台剪贴板操作的安全方式
      vscode.env.clipboard.writeText(content).then(() => {
        vscode.window.showInformationMessage('临时笔记: 内容已复制到剪贴板');
      });
    })
  );

  // 步骤 5：注册"一键清空"命令
  // 使用模态确认对话框防止误操作
  // 命令 ID 'tempNotes.clear' 需与 package.json 中 contributes.commands 的 ID 一致
  context.subscriptions.push(
    vscode.commands.registerCommand('tempNotes.clear', () => {
      // 弹出模态确认对话框
      // modal: true 意味着用户必须先回应此对话框才能继续操作
      // 确认文字"确认清空"明确标识操作后果
      vscode.window.showWarningMessage(
        '确定要清空所有笔记内容吗？此操作不可撤销',
        { modal: true },
        '确认清空'
      ).then((selection) => {
        if (selection === '确认清空') {
          // 用户确认后：清空 globalState 中的笔记数据
          context.globalState.update(storageKey, '');

          // 通知 webview 清空编辑器显示内容
          notesProvider.postMessageToWebview({ type: 'cleared' });

          vscode.window.showInformationMessage('临时笔记: 内容已清空');
        }
        // 用户取消时不执行任何操作
      });
    })
  );
}

/**
 * deactivate - 扩展停用清理函数
 *
 * 当 VSCode 停用扩展时调用（如用户卸载、禁用扩展或关闭窗口）。
 * 主要清理工作已由 context.subscriptions 中的 Disposable 自动完成，
 * 此函数保留用于未来可能需要的额外清理逻辑。
 *
 * @returns {void}
 *
 * 注意事项：
 *   - 所有通过 context.subscriptions.push() 注册的资源会在
 *     扩展停用时由 VSCode 自动调用 dispose() 释放
 *   - globalState 数据不受扩展停用影响，会持久保存
 *   - 如果有耗时的异步清理操作，应返回 Promise 确保
 *     清理完成后再退出
 */
export function deactivate(): void {
  // 当前无需额外清理操作
  // WebviewViewProvider 和命令注册的 Disposable
  // 已通过 context.subscriptions 自动管理
}