#!/usr/bin/env bash
# Strata 桌面版冷备份脚本（macOS / Linux 终端、Windows Git Bash）。
# 原理：完全退出 Strata 后，整目录复制系统 userData（db/ PostgreSQL 数据 +
# uploads/ 附件 + db-credentials.json 凭据），不做运行中热拷贝。
# 用法：bash db/backup.sh
# 可选环境变量：
#   STRATA_DATA_DIR    指定用户数据目录（默认按平台取系统目录）
#   STRATA_BACKUP_DIR  指定备份输出根目录（默认 ~/strata-backups）
set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
用法: bash db/backup.sh

先完全退出 Strata 桌面应用，再运行本脚本。脚本会：
  1. 检查应用 / PostgreSQL / 采集服务是否仍在运行（仍在运行则拒绝备份）；
  2. 将整个用户数据目录冷拷贝到带时间戳的新目录（含 db/、uploads/、db-credentials.json）；
  3. 校验关键文件存在并输出备份路径。

默认数据目录：
  macOS    ~/Library/Application Support/strata-desktop
  Windows  %APPDATA%\strata-desktop（Git Bash 下）
  Linux    ~/.config/strata-desktop

可用 STRATA_DATA_DIR 覆盖数据目录，STRATA_BACKUP_DIR 覆盖备份根目录（默认 ~/strata-backups）。
开发数据 .dev-data/ 不含本地数据库凭据：请先停止 pnpm dev:db，再手动整目录备份 .dev-data/。
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  '') ;;
  *) echo "未知参数：$1（使用 --help 查看用法）" >&2; exit 2 ;;
esac

OS_NAME="$(uname -s)"
case "$OS_NAME" in
  Darwin)
    DATA_DIR="${STRATA_DATA_DIR:-$HOME/Library/Application Support/strata-desktop}"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    RAW_DATA="${STRATA_DATA_DIR:-${APPDATA:-$HOME/AppData/Roaming}/strata-desktop}"
    if command -v cygpath >/dev/null 2>&1; then
      DATA_DIR="$(cygpath -u "$RAW_DATA")"
    else
      DATA_DIR="$RAW_DATA"
    fi
    ;;
  Linux)
    DATA_DIR="${STRATA_DATA_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/strata-desktop}"
    ;;
  *)
    echo "不支持的平台：$OS_NAME。请手动完全退出 Strata 后整目录复制用户数据目录。" >&2
    exit 1
    ;;
esac
DATA_DIR="${DATA_DIR%/}"

if [ ! -d "$DATA_DIR" ]; then
  echo "未找到桌面版用户数据目录：$DATA_DIR" >&2
  echo "若改动过数据目录，请用 STRATA_DATA_DIR 指定；开发数据（.dev-data/）请按 --help 中的说明手动备份。" >&2
  exit 1
fi
if [ ! -f "$DATA_DIR/db/PG_VERSION" ] || [ ! -f "$DATA_DIR/db-credentials.json" ]; then
  echo "数据目录不完整（缺少 db/PG_VERSION 或 db-credentials.json）：$DATA_DIR" >&2
  echo "请确认桌面版至少成功启动过一次，且传入了正确的 STRATA_DATA_DIR。" >&2
  exit 1
fi

RUNNING=""
PG_PID_FILE="$DATA_DIR/db/postmaster.pid"
if [ -f "$PG_PID_FILE" ]; then
  PG_PID="$(head -n 1 "$PG_PID_FILE" 2>/dev/null | tr -cd '0-9')"
  if [ -n "$PG_PID" ]; then
    case "$OS_NAME" in
      MINGW*|MSYS*|CYGWIN*)
        if command -v tasklist.exe >/dev/null 2>&1 \
          && tasklist.exe //FI "PID eq $PG_PID" //NH 2>/dev/null | grep -qi 'postgres\.exe'; then
          RUNNING="PostgreSQL (PID $PG_PID)"
        fi
        ;;
      *)
        if kill -0 "$PG_PID" 2>/dev/null \
          && ps -p "$PG_PID" -o comm= 2>/dev/null | grep -qi 'postgres'; then
          RUNNING="PostgreSQL (PID $PG_PID)"
        fi
        ;;
    esac
  fi
fi

if [ -z "$RUNNING" ]; then
  case "$OS_NAME" in
    MINGW*|MSYS*|CYGWIN*)
      if command -v tasklist.exe >/dev/null 2>&1; then
        if tasklist.exe //FI "IMAGENAME eq Strata.exe" //NH 2>/dev/null | grep -qi 'Strata\.exe'; then
          RUNNING="Strata"
        elif tasklist.exe //FI "IMAGENAME eq strata-collector.exe" //NH 2>/dev/null | grep -qi 'strata-collector\.exe'; then
          RUNNING="strata-collector"
        fi
      fi
      ;;
    Darwin)
      if pgrep -x Strata >/dev/null 2>&1; then
        RUNNING="Strata"
      elif pgrep -x strata-collector >/dev/null 2>&1; then
        RUNNING="strata-collector"
      fi
      ;;
    *)
      if pgrep -x strata-desktop >/dev/null 2>&1 || pgrep -x Strata >/dev/null 2>&1; then
        RUNNING="Strata"
      fi
      ;;
  esac
fi

if [ -n "$RUNNING" ]; then
  echo "检测到仍在运行：$RUNNING。请先完全退出 Strata，并等待后台 postgres / 采集服务退出后再备份。" >&2
  echo "不要在应用运行时热拷贝 PostgreSQL 数据目录。" >&2
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_ROOT="${STRATA_BACKUP_DIR:-$HOME/strata-backups}"
DEST="$BACKUP_ROOT/strata-desktop-$STAMP"
if [ -e "$DEST" ]; then
  echo "目标备份目录已存在：$DEST，请稍后重试或指定新的 STRATA_BACKUP_DIR。" >&2
  exit 1
fi

mkdir -p "$BACKUP_ROOT"
mkdir -p "$DEST"
echo "正在冷备份：$DATA_DIR"
echo "        -> $DEST"
cp -Rp "$DATA_DIR/." "$DEST/"

if [ ! -f "$DEST/db/PG_VERSION" ] || [ ! -f "$DEST/db-credentials.json" ]; then
  echo "备份校验失败：$DEST 缺少 db/PG_VERSION 或 db-credentials.json，请检查磁盘空间后删除该目录并重试。" >&2
  exit 1
fi

SIZE="$(du -sh "$DEST" 2>/dev/null | awk '{print $1}')"
echo "备份完成：$DEST${SIZE:+（${SIZE}）}"
echo "注意：db/ 与 db-credentials.json 必须成对保存；恢复前先退出 Strata，再整目录放回原位置。"
echo "详细恢复步骤见 README「备份与恢复（桌面版）」。"
