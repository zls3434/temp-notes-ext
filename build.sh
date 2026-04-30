#!/bin/bash
# ============================================================================
# 文件：pack.sh
# 修改日期：2026-04-30
# 修改人：zls3434
# 修改目的：一键编译打包脚本，自动化从类型检查到生成 .vsix 安装包的全流程
# 主要功能：
#   1. 执行 TypeScript 类型检查（tsc --noEmit）
#   2. 执行 esbuild 编译打包（构建 extension.js 和 webview.js）
#   3. 执行 @vscode/vsce 打包为 .vsix 文件
# 项目角色：作为项目发布流程的入口脚本
#
# 使用方式：
#   ./build.sh              # 完整流程：类型检查 + 编译 + 打包
#   ./build.sh --check      # 仅类型检查
#   ./build.sh --build      # 仅编译（跳过类型检查）
#   ./build.sh --vsix       # 仅打包 .vsix（需先编译）
#
# 流程图：
#   [tsc --noEmit] → [esbuild 构建] → [vsce package] → [生成 .vsix]
#        ↓                ↓                ↓
#     类型检查通过     编译产物到 out/    产出到项目根目录
# ============================================================================

set -euo pipefail

# ============================================================================
# 颜色常量定义（ANSI 转义码）
# 使终端输出中各步骤有视觉区分
# ============================================================================
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
BRIGHT='\033[1m'
RESET='\033[0m'

# ============================================================================
# 项目路径配置
# ============================================================================
# SCRIPT_DIR - 脚本所在目录（即项目根目录）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# OUT_DIR - esbuild 编译输出目录
OUT_DIR="${SCRIPT_DIR}/out"

# ============================================================================
# 开始计时
# ============================================================================
START_TIME=$(date +%s)

# ============================================================================
# 步骤1：TypeScript 类型检查
# 使用 tsc --noEmit 进行类型检查，不生成编译产物
# 这一步用于在编译前发现类型错误，确保代码质量
# 注意：--noEmit 确保不生成 .js 文件（实际编译由 esbuild 完成）
# ============================================================================
step_type_check() {
    echo ""
    echo -e "${YELLOW}${BRIGHT} 🔍  步骤 1/3：TypeScript 类型检查 ${RESET}"
    echo "──────────────────────────────────────────────────"

    # 执行 tsc 类型检查
    echo "  $ npx tsc --noEmit"
    if ! npx tsc --noEmit 2>&1; then
        echo -e "${RED}${BRIGHT}  ❌ 类型检查失败${RESET}"
        exit 1
    fi
    echo -e "  ${GREEN}✅ 类型检查通过${RESET}"
}

# ============================================================================
# 步骤2：esbuild 编译打包
# 调用 esbuild.js 构建脚本，将 TypeScript 源码编译为 JavaScript
# 产出两个文件：
#   - out/extension.js：扩展主进程代码（CommonJS 格式）
#   - out/webview.js：Webview 端代码（IIFE 格式，包含 CodeMirror 6）
# 注意：生产构建时 esbuild 会启用 minify 压缩代码
# ============================================================================
step_build() {
    echo ""
    echo -e "${CYAN}${BRIGHT} 🔨  步骤 2/3：esbuild 编译打包 ${RESET}"
    echo "──────────────────────────────────────────────────"

    # 执行 esbuild 构建
    echo "  $ node esbuild.js"
    if ! node esbuild.js 2>&1; then
        echo -e "${RED}${BRIGHT}  ❌ 编译失败${RESET}"
        exit 1
    fi

    # 验证编译产物是否存在
    if [ ! -f "${OUT_DIR}/extension.js" ]; then
        echo -e "${RED}  ❌ 编译产物缺失: ${OUT_DIR}/extension.js${RESET}"
        exit 1
    fi
    if [ ! -f "${OUT_DIR}/webview.js" ]; then
        echo -e "${RED}  ❌ 编译产物缺失: ${OUT_DIR}/webview.js${RESET}"
        exit 1
    fi

    # 显示产物大小，帮助开发者判断打包体积是否合理
    # macOS 的 stat 使用 -f %z 获取字节数，Linux 使用 -c %s
    if [[ "$OSTYPE" == "darwin"* ]]; then
        EXT_SIZE=$(echo "scale=1; $(stat -f %z "${OUT_DIR}/extension.js") / 1024" | bc)
        WEB_SIZE=$(echo "scale=1; $(stat -f %z "${OUT_DIR}/webview.js") / 1024" | bc)
    else
        EXT_SIZE=$(echo "scale=1; $(stat -c %s "${OUT_DIR}/extension.js") / 1024" | bc)
        WEB_SIZE=$(echo "scale=1; $(stat -c %s "${OUT_DIR}/webview.js") / 1024" | bc)
    fi

    echo -e "  ${GREEN}✅ 编译完成${RESET}"
    echo "    extension.js: ${EXT_SIZE} KB"
    echo "    webview.js:   ${WEB_SIZE} KB"
}

# ============================================================================
# 步骤3：vsce 打包为 .vsix
# 使用 @vscode/vsce 将扩展打包为 .vsix 安装包
# .vsix 是 VSCode 扩展的标准分发格式，用户可直接安装
#
# 打包过程说明：
#   1. vsce 读取 package.json 的元数据（名称、版本、发布者等）
#   2. 根据 .vscodeignore 排除不需要的文件（源码、node_modules 等）
#   3. 将剩余文件打包为 ZIP 格式并重命名为 .vsix
#
# 注意事项：
#   - 需要确保 package.json 中的字段完整且格式正确
#   - 图标文件（icons/icon.svg）需要存在，否则打包会报错
# ============================================================================
step_package() {
    echo ""
    echo -e "${GREEN}${BRIGHT} 📦  步骤 3/3：打包 .vsix 文件 ${RESET}"
    echo "──────────────────────────────────────────────────"

    # 执行 vsce 打包
    # --allow-missing-repository: 跳过缺少 repository 字段的警告确认
    # --skip-license: 跳过缺少 LICENSE 文件的警告确认
    echo "  $ npx @vscode/vsce package --allow-missing-repository --skip-license"
    if ! npx @vscode/vsce package --allow-missing-repository --skip-license 2>&1; then
        echo -e "${RED}${BRIGHT}  ❌ VSIX 打包失败${RESET}"
        exit 1
    fi

    # 从 package.json 中读取扩展名称和版本号，构造 .vsix 文件名
    # 文件名格式为 {name}-{version}.vsix（如 temp-notes-0.0.1.vsix）
    PKG_NAME=$(node -e "console.log(require('./package.json').name)")
    PKG_VERSION=$(node -e "console.log(require('./package.json').version)")
    VSIX_FILE="${PKG_NAME}-${PKG_VERSION}.vsix"
    VSIX_PATH="${SCRIPT_DIR}/${VSIX_FILE}"

    # 验证 .vsix 文件已生成
    if [ -f "${VSIX_PATH}" ]; then
        if [[ "$OSTYPE" == "darwin"* ]]; then
            VSIX_SIZE=$(echo "scale=1; $(stat -f %z "${VSIX_PATH}") / 1024" | bc)
        else
            VSIX_SIZE=$(echo "scale=1; $(stat -c %s "${VSIX_PATH}") / 1024" | bc)
        fi
        echo -e "  ${GREEN}✅ 打包完成${RESET}"
        echo -e "    ${BRIGHT}输出文件: ${VSIX_FILE} (${VSIX_SIZE} KB)${RESET}"
        echo "    安装方式: code --install-extension ${VSIX_FILE}"
    else
        echo -e "${RED}  ❌ 未找到 .vsix 文件: ${VSIX_FILE}${RESET}"
        exit 1
    fi
}

# ============================================================================
# 主流程入口
# 解析命令行参数，决定执行哪些步骤
# ============================================================================
echo ""
echo -e "${CYAN}${BRIGHT}══════════════════════════════════════════════════${RESET}"
echo -e "${CYAN}${BRIGHT}  临时笔记 VSCode 插件 - 一键编译打包${RESET}"
echo -e "${CYAN}${BRIGHT}══════════════════════════════════════════════════${RESET}"

# 切换到项目根目录，确保后续命令在正确的路径下执行
cd "${SCRIPT_DIR}"

# 解析命令行参数
MODE="all"
for arg in "$@"; do
    case "${arg}" in
        --check)
            MODE="check"
            ;;
        --build)
            MODE="build"
            ;;
        --vsix)
            MODE="vsix"
            ;;
        -h|--help)
            echo ""
            echo "用法: ./pack.sh [选项]"
            echo ""
            echo "选项:"
            echo "  (无参数)        完整流程：类型检查 + 编译 + 打包"
            echo "  --check         仅执行 TypeScript 类型检查"
            echo "  --build         仅执行 esbuild 编译（跳过类型检查）"
            echo "  --vsix          仅打包 .vsix（需先完成编译）"
            echo "  -h, --help      显示帮助信息"
            echo ""
            exit 0
            ;;
        *)
            echo -e "${RED}未知参数: ${arg}${RESET}"
            echo "使用 --help 查看帮助"
            exit 1
            ;;
    esac
done

# 根据模式分派到对应的步骤
case "${MODE}" in
    check)
        # 仅类型检查模式
        step_type_check
        ;;
    build)
        # 仅编译模式（跳过类型检查，适用于快速开发迭代）
        step_build
        ;;
    vsix)
        # 仅打包模式（需先手动完成编译）
        step_package
        ;;
    all)
        # 完整流程：类型检查 → 编译 → 打包
        step_type_check
        step_build
        step_package
        ;;
esac

# 计算并显示总耗时
END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))

echo ""
echo -e "${GREEN}${BRIGHT}══════════════════════════════════════════════════${RESET}"
echo -e "${GREEN}${BRIGHT}  全部完成！耗时 ${ELAPSED}s${RESET}"
echo -e "${GREEN}${BRIGHT}══════════════════════════════════════════════════${RESET}"
echo ""