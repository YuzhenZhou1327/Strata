#!/usr/bin/env bash
# 公开推送前的本地安全闸门：只输出路径、类别和提交位置，不输出秘密或个人内容。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
FAILED=0

warn() {
  echo "BLOCK: $1"
  FAILED=1
}

echo "== 当前与暂存文件 =="
for path in $(git diff --name-only; git diff --cached --name-only; git ls-files --others --exclude-standard) ; do
  case "$path" in
    .env.example)
      ;;
    .env|.env.*|backups/*|ops/logs/*|uploads/*|private-data/*|data/private/*|*.dump|*.backup|*.pgdump|*.db|*.sqlite|*.sqlite3|*.pem|*.p12|*.pfx|id_rsa*|id_ed25519*)
      warn "$path：私有配置、备份、日志或个人数据文件"
      ;;
  esac
done

for path in $(git ls-files 'backups/*' 'ops/logs/*' 'uploads/*' 'private-data/*' 'data/private/*' '*.dump' '*.backup' '*.pgdump' '*.db' '*.sqlite' '*.sqlite3'); do
  warn "$path：已跟踪的备份、日志或数据库文件"
done

content_files() {
  git ls-files -z --cached --others --exclude-standard -- . ':!ops/check-public-safety.sh' ':!*.example' "$@"
}

echo "== 秘密特征 =="
if matches=$(content_files | xargs -0 grep -l -E -- '-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----|sk-[A-Za-z0-9_-]{16,}|localdev-[A-Za-z0-9-]{12,}' || true); then
  if [ -n "$matches" ]; then
    while IFS= read -r path; do
      [ -n "$path" ] && warn "$path：疑似密钥或凭据"
    done <<< "$matches"
  fi
fi
if matches=$(content_files ':!docker-compose.yml' ':!*.test.ts' | xargs -0 grep -l -E 'postgres://[^ ]+:[^ ]+@' || true); then
  if [ -n "$matches" ]; then
    while IFS= read -r path; do
      [ -n "$path" ] && warn "$path：疑似数据库凭据"
    done <<< "$matches"
  fi
fi

echo "== 个人数据特征 =="
if matches=$(content_files | xargs -0 grep -l -i -E '浦发|智慧尽调|晨会助手|Analyst Kit|Business Center|年报抽取|人均访问|月活 \+30' || true); then
  if [ -n "$matches" ]; then
    while IFS= read -r path; do
      [ -n "$path" ] && warn "$path：疑似可识别个人经历或项目组合"
    done <<< "$matches"
  fi
fi

echo "== Git 历史 =="
if git log --all --name-only --pretty=format: -- backups/ .env | sort -u | awk 'NF{found=1} END{exit found?0:1}'; then
  warn "Git 历史含 .env 或 backups/，需要用户确认历史清理与可能的秘密轮换"
fi

for commit in $(git log -10 --format=%H); do
  if git show -s --format=%B "$commit" | awk 'BEGIN{IGNORECASE=1} /PRIVATE KEY|sk-[A-Za-z0-9_-]{16,}|localdev-[A-Za-z0-9-]{12,}/{found=1} END{exit found?0:1}'; then
    warn "$commit：commit message 疑似含秘密"
  fi
done

if [ "${1:-}" = "--with-tests" ]; then
  echo "== 自动化质量门禁 =="
  npm test --workspace api
  npx tsc --noEmit -p api/tsconfig.json
  npm run build --workspace web
  npm run lint --workspace web
  npx tsx --test web/test/jobSorting.test.ts
  git diff --check
fi

if [ "$FAILED" -eq 0 ]; then
  echo "PASS: 当前文件、暂存内容、秘密特征与历史检查未发现公开阻断项"
else
  echo "FAIL: 存在公开阻断项，不得推送"
fi
exit "$FAILED"
