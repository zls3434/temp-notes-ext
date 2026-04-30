# Tasks

- [x] Task 1: 初始化 VSCode 扩展项目结构
  - [x] SubTask 1.1: 创建 package.json（扩展清单，包含 contributes、activationEvents、dependencies）
  - [x] SubTask 1.2: 创建 tsconfig.json（TypeScript 编译配置）
  - [x] SubTask 1.3: 创建 src/extension.ts（扩展入口文件，注册视图并提供激活/停用逻辑）
  - [x] SubTask 1.4: 创建 .vscodeignore 和基础构建脚本配置（使用 esbuild 替代 tsc）

- [x] Task 2: 实现侧边栏笔记视图注册
  - [x] SubTask 2.1: 在 package.json 中注册 View Container 和 View（资源管理器区域下方）
  - [x] SubTask 2.2: 创建 src/notesViewProvider.ts（实现 WebviewViewProvider）

- [x] Task 3: 实现 WebView 笔记编辑器
  - [x] SubTask 3.1: 创建 src/notesViewProvider.ts（WebView 视图管理，HTML 生成，消息通信）
  - [x] SubTask 3.2: 创建 src/webview.ts（CodeMirror 6 编辑器客户端逻辑）
  - [x] SubTask 3.3: 样式集成在 notesViewProvider.ts 的 HTML 模板中（含 VSCode 主题变量和自动换行）

- [x] Task 4: 实现 Markdown 语法高亮（编辑态着色）
  - [x] SubTask 4.1: 在 WebView 编辑器中集成 CodeMirror 6，支持 Markdown 语法着色
  - [x] SubTask 4.2: 配置 Markdown 语法高亮主题与样式（oneDark + 代码块语言支持）
  - [x] SubTask 4.3: 确保编辑器同时支持自动换行（lineWrapping）与 Markdown 高亮

- [x] Task 5: 实现项目绑定存储与自动保存
  - [x] SubTask 5.1: 在 src/extension.ts 中实现 getStorageKey()（按工作区路径隔离的 globalState 键名）
  - [x] SubTask 5.2: 在 WebView 中实现输入防抖（500ms）后自动发送保存消息
  - [x] SubTask 5.3: 在 notesViewProvider.ts 中处理 update 消息，调用 globalState 持久化内容

- [x] Task 6: 实现快速复制按钮
  - [x] SubTask 6.1: 在 package.json menus 中注册复制命令到 view/title navigation 组
  - [x] SubTask 6.2: 在 extension.ts 中实现复制逻辑（读取 globalState 内容，写入剪贴板，显示提示）

- [x] Task 7: 实现一键清空按钮（带二次确认）
  - [x] SubTask 7.1: 在 package.json menus 中注册清空命令到 view/title navigation 组
  - [x] SubTask 7.2: 在 extension.ts 中实现 showWarningMessage 模态二次确认对话框
  - [x] SubTask 7.3: 确认后清空 globalState 内容并通知 WebView 清空编辑器

# Task Dependencies
- [Task 2] depends on [Task 1]
- [Task 3] depends on [Task 2]
- [Task 4] depends on [Task 3]
- [Task 5] depends on [Task 2]
- [Task 6] depends on [Task 5]
- [Task 7] depends on [Task 5]
- Task 4 与 Task 5 可并行
- Task 6 与 Task 7 可并行