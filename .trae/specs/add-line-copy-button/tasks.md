# Tasks

- [x] Task 1: 在 webview.ts 中实现行号区域悬浮复制按钮逻辑
  - [x] SubTask 1.1: 实现 initLineCopyButton() 函数，在 editor.dom 上注册 mousemove/mouseleave/click 事件
  - [x] SubTask 1.2: 监听 mousemove 事件，判定鼠标是否在行号（.cm-gutters）区域
  - [x] SubTask 1.3: 通过 getOrCreateCopyButton() 懒创建单例复制按钮 DOM 元素（含 SVG 图标）
  - [x] SubTask 1.4: 点击时获取行内容，通过 postMessage 发送 { type: 'copyLine', content: lineText } 消息
  - [x] SubTask 1.5: 点击后通过 showCopyTooltip() 显示"已复制"提示，1.5s 后淡出消失
  - [x] SubTask 1.6: 空行（仅含空白字符）不显示复制按钮（通过 line.text.trim() === '' 判断）

- [x] Task 2: 在 notesViewProvider.ts 中添加复制按钮和提示的 CSS 样式
  - [x] SubTask 2.1: 添加 .line-copy-btn 样式（绝对定位、SVG 图标、hover 效果、VSCode 主题变量）
  - [x] SubTask 2.2: 添加 .line-copy-tooltip 样式和 @keyframes copyTooltipFade 动画
  - [x] SubTask 2.3: 按钮使用 opacity 定位不遮挡行号，pointer-events:auto 仅在按钮上生效

- [x] Task 3: 在 notesViewProvider.ts 中添加 copyLine 消息处理
  - [x] SubTask 3.1: 在 onDidReceiveMessage switch 中增加 'copyLine' case
  - [x] SubTask 3.2: 使用 vscode.env.clipboard.writeText 写入剪贴板，成功后显示信息提示

# Task Dependencies
- [Task 2] depends on [Task 1]
- [Task 3] 与 [Task 1] 可并行（消息协议在 Task 1 中定义）