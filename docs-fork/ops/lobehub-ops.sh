#!/usr/bin/env bash
# =============================================================================
# lobehub-ops — LobeHub Fork 标准运维工具
#
# 把 docs-fork 与知识库《LobeHub Fork 当前维护与升级 SOP》里散落的注意事项
# 固化进命令，避免每次手工拼命令时漏掉某一条。
#
#   status      现状一屏（镜像/版本/迁移/容器/健康）
#   doctor      环境自检（compose/env/网关/代理例外/网络）
#   check       升级预检（只读：上游差异、补丁冲突矩阵、迁移破坏性）
#   pull        取镜像（--sha <提交> [--tag <本地标签>]，自动选源与校验）
#   deploy      备份 → 换 tag → 重建 → 验收 → 失败自动回滚
#   verify      独立验收（可单独跑）
#   rollback    回滚到上一个可用镜像
#   env         安全写 .env（备份 + 幂等 + 防变量截断）
#   prune       清理旧备份（默认保留最近 5 个 dump / 20 个配置备份）
#
# 铁律（脚本已内置，不要绕过）：
#   1. 绝不 `compose down`（会删 lobe-network，工具通道全断）
#   2. 版本判定看迁移水位，`/api/version` 只是辅助
#   3. 改 .env 必须重建容器，restart 不重读
#   4. 验收不过自动回滚，不做"看起来起来了"的放行
#   5. 取镜像先判定是否真在推进，不做无意义重试
# =============================================================================

set -uo pipefail

readonly SVC_DIR="/vol1/1000/docker/Services/lobe-chat-db"
readonly SRC_DIR="/vol1/1000/docker/Services/lobehub-src"
readonly COMPOSE="$SVC_DIR/docker-compose.yml"
readonly ENVFILE="$SVC_DIR/.env"
readonly BACKUP_DIR="$SVC_DIR/backups"
readonly STATE_FILE="$SVC_DIR/.lobehub-ops-state.json"
readonly SERVICE="lobe"
readonly CONTAINER="lobe-database"
readonly PG_CONTAINER="lobe-postgres"
readonly PGHOST_TARGET="6666"   # 仅用于文档提示，不参与连接

readonly C_RED=$'\033[31m'; readonly C_GRN=$'\033[32m'; readonly C_YEL=$'\033[33m'
readonly C_DIM=$'\033[2m';  readonly C_RST=$'\033[0m'

log()  { printf '%s[%s]%s %s\n' "$C_DIM" "$(date +%H:%M:%S)" "$C_RST" "$*"; }
ok()   { printf '%s✅ %s%s\n' "$C_GRN" "$*" "$C_RST"; }
warn() { printf '%s⚠️  %s%s\n' "$C_YEL" "$*" "$C_RST"; }
die()  { printf '%s❌ %s%s\n' "$C_RED" "$*" "$C_RST" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "缺少命令: $1"; }
need docker; need python3

# ---------- 状态文件 ----------
state_get() {
  [ -f "$STATE_FILE" ] || { echo ""; return; }
  python3 - "$STATE_FILE" "$1" <<'PY'
import json, sys
try:
    print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))
except Exception:
    print("")
PY
}

state_set() {
  python3 - "$STATE_FILE" "$@" <<'PY'
import json, os, sys
path = sys.argv[1]
data = {}
if os.path.exists(path):
    try: data = json.load(open(path))
    except Exception: data = {}
args = sys.argv[2:]
for i in range(0, len(args) - 1, 2):
    data[args[i]] = args[i + 1]
json.dump(data, open(path, "w"), ensure_ascii=False, indent=2)
PY
}

# ---------- 基础探测 ----------
current_image() {
  docker inspect "$CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true
}

deployed_version() {
  curl -s -m 5 http://localhost:3210/api/version 2>/dev/null || true
}

migration_count() {
  docker exec "$PG_CONTAINER" psql -U postgres -d lobe -tAc \
    "SELECT count(*) FROM drizzle.__drizzle_migrations;" 2>/dev/null | tr -d ' ' || true
}

image_revision() {
  docker inspect "$1" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true
}

restart_count() {
  docker inspect "$CONTAINER" --format '{{.RestartCount}}' 2>/dev/null || echo "?"
}

container_status() {
  docker ps --filter "name=^${CONTAINER}$" --format '{{.Status}}' 2>/dev/null || true
}

# =============================================================================
# status —— 一屏现状
# =============================================================================
cmd_status() {
  local img ver mig rev rest st
  img=$(current_image); ver=$(deployed_version); mig=$(migration_count)
  rev=$(image_revision "$img"); rest=$(restart_count); st=$(container_status)

  echo "──────────────── LobeHub 现状 ────────────────"
  printf '  容器      %s\n' "${st:-未运行}"
  printf '  镜像      %s\n' "${img:-未知}"
  printf '  revision  %s\n' "${rev:-未知}"
  printf '  版本      %s\n' "${ver:-不可达}"
  printf '  迁移水位  %s\n' "${mig:-未知}"
  printf '  重启次数  %s\n' "$rest"
  printf '  上次部署  %s\n' "$(state_get last_deploy_at)"
  printf '  上一镜像  %s\n' "$(state_get previous_tag)"
  echo "──────────────── 通知通道 ────────────────"
  local ntfy gotify
  ntfy=$(docker exec "$CONTAINER" sh -c 'echo $NTFY_URL' 2>/dev/null || true)
  gotify=$(docker exec "$CONTAINER" sh -c 'echo $GOTIFY_URL' 2>/dev/null || true)
  printf '  NTFY_URL  %s\n' "${ntfy:-未配置}"
  printf '  GOTIFY    %s\n' "${gotify:-未配置}"
  echo "──────────────── 健康判据 ────────────────"
  if [ -n "$st" ]; then
    if [ "${rest:-1}" -gt 0 ] 2>/dev/null; then warn "重启次数 > 0，需查日志"; else ok "RestartCount=0"; fi
  else
    warn "容器未运行"
  fi
  docker logs "$CONTAINER" --since 30m 2>&1 | grep -q "database migration pass" \
    && ok "近 30 分钟有 migration pass" || warn "近 30 分钟未见 migration pass（长期运行属正常）"
  docker logs "$CONTAINER" --since 30m 2>&1 | grep -q "Gateway: Started successfully" \
    && ok "近 30 分钟有 Gateway Started" || warn "近 30 分钟未见 Gateway Started（长期运行属正常）"
  echo "──────────────── 相关容器 ────────────────"
  docker ps --format '{{.Names}}\t{{.Status}}' | grep -E "^(lobe-agent-gateway|lobe-device-gateway|downstash|lobe-hook-hub)" || echo "  (无)"
}

# =============================================================================
# doctor —— 环境自检
# =============================================================================
cmd_doctor() {
  local fail=0
  echo "──────────────── 环境自检 ────────────────"

  [ -f "$COMPOSE" ] && ok "compose 存在" || { warn "compose 缺失: $COMPOSE"; fail=1; }
  docker compose -f "$COMPOSE" config --quiet 2>/dev/null \
    && ok "compose 语法通过" || { warn "compose 语法错误"; fail=1; }

  # 铁律 1：绝不允许 down
  grep -qE '^\s*docker compose .*\bdown\b' "$0" 2>/dev/null && warn "脚本内出现 down，属违规"

  # 铁律 4：.env 与 /etc/environment 的覆盖关系
  if [ -f /etc/environment ]; then
    local override
    override=$(grep -oE '^(JWKS_KEY|SERVICE_TOKEN|AGENT_GATEWAY_URL|DEVICE_GATEWAY_URL|NTFY_[A-Z_]+)=' /etc/environment 2>/dev/null | tr -d '=' || true)
    if [ -n "$override" ]; then
      warn "/etc/environment 存在同名全局变量，会覆盖 compose 插值: $(echo "$override" | tr '\n' ' ')"
      fail=1
    else
      ok "/etc/environment 无关键变量冲突"
    fi
  fi

  # Gateway 实际注入值（checkGatewayConfig 有已知假阳性，以容器内值为准）
  local agw tok
  agw=$(docker exec "$CONTAINER" sh -c 'echo $AGENT_GATEWAY_URL' 2>/dev/null || true)
  tok=$(docker exec "$CONTAINER" sh -c '[ -n "$AGENT_GATEWAY_SERVICE_TOKEN" ] && echo SET' 2>/dev/null || true)
  [ -n "$agw" ] && ok "AGENT_GATEWAY_URL=$agw" || { warn "AGENT_GATEWAY_URL 缺失"; fail=1; }
  [ "$tok" = "SET" ] && ok "AGENT_GATEWAY_SERVICE_TOKEN 已注入" || { warn "GATEWAY TOKEN 缺失"; fail=1; }

  # 通知通道
  local ntfy
  ntfy=$(docker exec "$CONTAINER" sh -c 'echo $NTFY_URL' 2>/dev/null || true)
  if [ -n "$ntfy" ]; then
    docker exec "$CONTAINER" sh -c 'wget -qO- --timeout=5 "$NTFY_URL/v1/health"' >/dev/null 2>&1 \
      && ok "ntfy 可达 ($ntfy)" || { warn "ntfy 配置了但容器内不可达（查 NO_PROXY 与网络）"; fail=1; }
    docker inspect "$CONTAINER" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' 2>/dev/null \
      | grep -q ntfy && ok "已接入 ntfy 网络" || warn "未接入 ntfy_default 网络"
  else
    warn "NTFY_URL 未配置（回退 gotify）"
  fi

  # 数据库可达
  [ -n "$(migration_count)" ] && ok "数据库可读" || { warn "数据库不可读"; fail=1; }

  echo "────────────────"
  if [ "$fail" -eq 0 ]; then ok "doctor 全通过"; else warn "doctor 发现问题（见上）"; fi
  return "$fail"
}


# ---------- ntfy 通知（部署结果主动推送，凭据取自桥接配置） ----------
notify_ntfy() {
  local title="$1" msg="$2" prio="${3:-4}"
  local bridge_env=/vol1/1000/docker/Services/gotify-ntfy-bridge/.env
  [ -f "$bridge_env" ] || return 0
  local url token
  url=$(grep -m1 '^NTFY_URL=' "$bridge_env" | cut -d= -f2-)
  token=$(grep -m1 '^NTFY_TOKEN=' "$bridge_env" | cut -d= -f2-)
  [ -z "$url" ] && return 0
  NTFY_URL="$url" NTFY_TOKEN="$token" NTFY_TITLE="$title" NTFY_MSG="$msg" NTFY_PRIO="$prio" python3 -c '
import json, os, urllib.request
url = os.environ["NTFY_URL"].rstrip("/") + "/"
data = json.dumps({
    "topic": "gotify",
    "title": os.environ["NTFY_TITLE"],
    "message": os.environ["NTFY_MSG"],
    "priority": int(os.environ["NTFY_PRIO"]),
}).encode()
req = urllib.request.Request(url, data=data, method="POST", headers={
    "Authorization": "Bearer " + os.environ["NTFY_TOKEN"],
    "Content-Type": "application/json",
})
try:
    urllib.request.urlopen(req, timeout=10).read()
except Exception as exc:
    print("ntfy 通知失败:", exc)
'
}

# =============================================================================
# check —— 升级预检（只读，不改任何东西）
# =============================================================================
readonly PATCH_FILES=(
  "packages/prompts/src/toolResult/index.ts"
  "packages/env/src/tools.ts"
  "packages/web-crawler/src/crawlImpl/browserless.ts"
  "packages/web-crawler/src/utils/htmlToMarkdown.ts"
  "packages/business/const/src/llm.ts"
  "packages/business-server/src/notification/gotify.ts"
  "packages/business-server/src/agent-run/notifyAgentRunCompleted.ts"
  "packages/business-server/src/task/notifyScheduledTaskResult.ts"
  "apps/server/src/services/toolExecution/preprocessLhCommand.ts"
  "apps/server/src/services/agentRuntime/CompletionLifecycle/recall.ts"
  "apps/server/src/services/taskRunner/scheduleTick.ts"
  "apps/server/src/routers/lambda/userMemory.ts"
  "apps/server/src/modules/AgentRuntime/GatewayStreamNotifier.ts"
  "scripts/serverLauncher/startServer.js"
)

cmd_check() {
  local newtag="${1:-}" oldtag_arg="${2:-}"
  [ -z "$newtag" ] && die "用法: lobehub-ops check <新版本tag> [旧tag]   例: check v2.3.10 / check v2.3.9 v2.3.7"
  [ -d "$SRC_DIR/.git" ] || die "源码目录不是 git 仓库: $SRC_DIR"

  cd "$SRC_DIR" || die "无法进入 $SRC_DIR"
  local oldtag
  # 默认用「当前分支的基线 tag」；显式传第二个参数可比对任意历史区间（回归旧版判据时用）
  oldtag="${oldtag_arg:-$(git describe --tags --abbrev=0 2>/dev/null || true)}"
  [ -z "$oldtag" ] && die "无法确定当前基线 tag"
  [ "$oldtag" = "$newtag" ] && { warn "旧 tag 与新 tag 相同（${newtag}），区间为空——如需比对历史请显式传旧 tag，例如: check ${newtag} v2.3.7"; }

  echo "──────────────── 升级预检 ${oldtag} → ${newtag} ────────────────"

  log "拉取上游 tag（失败则退化到 compare API）..."
  GIT_SSL_NO_VERIFY=1 timeout 120 git fetch origin --tags >/dev/null 2>&1 || warn "git fetch 失败，尝试 compare API"

  if git rev-parse -q --verify "refs/tags/${newtag}" >/dev/null; then
    local commits files
    commits=$(git log --oneline "${oldtag}..${newtag}" 2>/dev/null | wc -l | tr -d ' ')
    files=$(git diff --name-only "${oldtag}..${newtag}" 2>/dev/null | wc -l | tr -d ' ')
    printf '  上游规模    %s commits / %s files\n' "$commits" "$files"

    echo "── 自定义补丁重叠矩阵（>0 = 上游改过，rebase 可能冲突）──"
    local f n hits=0
    for f in "${PATCH_FILES[@]}"; do
      n=$(git diff --numstat "${oldtag}..${newtag}" -- "$f" 2>/dev/null | wc -l | tr -d ' ')
      if [ "$n" -gt 0 ]; then
        printf '  %s%s%s  %s\n' "$C_YEL" "$(git diff --numstat "${oldtag}..${newtag}" -- "$f" | awk '{print "+"$1"/-"$2}')" "$C_RST" "$f"
        hits=$((hits+1))
      fi
    done
    [ "$hits" -eq 0 ] && ok "14 个补丁文件零重叠"

    # 口径：v2.3.8 起上游是 squash 提交，--grep 会把整批改动压成 1~2 个 commit，
    # commit 数不能当规模判据（实测 54 个 commit 的重叠最终只有 3 个文件真冲突）。
    # 改用「路径含 channel 的变更文件数」，量级可解释、可复算。
    local ch ch_files
    ch=$(git log --oneline "${oldtag}..${newtag}" --grep=channel -i 2>/dev/null | wc -l | tr -d ' ')
    ch_files=$(git diff --name-only "${oldtag}..${newtag}" 2>/dev/null | grep -ci 'channel' || true)
    if [ "${ch_files:-0}" -gt 0 ]; then
      warn "上游改动 ${ch_files} 个 channel 相关文件（含 channel 字样的 commit ${ch} 个，squash 下仅供参考）"
    fi

    # 真重叠面 = 上游改过 ∩ 我方分支改过。几千个文件里真正可能冲突的只有这一小块。
    local fork_branch="release/${oldtag}" overlap=""
    if git rev-parse -q --verify "refs/heads/${fork_branch}" >/dev/null 2>&1; then
      overlap=$(comm -12 \
        <(git diff --name-only "${oldtag}..${newtag}" 2>/dev/null | sort) \
        <(git diff --name-only "${oldtag}..${fork_branch}" 2>/dev/null | sort) | wc -l | tr -d ' ')
      printf "  真重叠面    %s 个文件（上游改过 ∩ %s 改过）\n" "$overlap" "$fork_branch"
      warn "冲突数仍须试合并且：cd $SRC_DIR && git worktree add --detach /tmp/.dry <tag> && cd /tmp/.dry && git merge --no-commit --no-ff ${fork_branch}、git diff --diff-filter=U"
    else
      warn "本地没有 ${fork_branch} 分支，无法算真重叠面（试合并且仍可做）"
    fi

    echo "── 迁移与破坏性 ──"
    local migs mig_files danger
    # 只数「新增的 .sql」：该目录里的 journal / meta 快照也会随迁移变更，
    # 按所有变更文件计数会把真实新增迁移数放大（实测 7 → 18）
    migs=$(git diff --diff-filter=A --name-only "${oldtag}..${newtag}" -- packages/database/migrations 2>/dev/null \
      | grep -c '\.sql$' || true)
    mig_files=$(git diff --name-only "${oldtag}..${newtag}" -- packages/database/migrations 2>/dev/null | wc -l | tr -d ' ')
    printf '  新增迁移    %s 个 SQL（该目录共 %s 个文件变更，含 journal/meta 快照）\n' "$migs" "$mig_files"
    local cur_mig base_tag
    cur_mig=$(migration_count 2>/dev/null || echo 0)
    base_tag=$(git describe --tags --abbrev=0 2>/dev/null || true)
    if [ "$oldtag" = "$base_tag" ] && [ "${cur_mig:-0}" -gt 0 ]; then
      printf '  水位预期    %s → %s（当前水位 + 新增）\n' "$cur_mig" "$((cur_mig + migs))"
    else
      printf "  水位预期    不适用（比对的是历史区间 %s..%s，当前水位 %s；这些迁移可能已在库里）\n" "$oldtag" "$newtag" "${cur_mig:-?}"
    fi
    danger=$(git diff "${oldtag}..${newtag}" -- packages/database/migrations 2>/dev/null \
      | grep -icE "^\+.*(DROP TABLE|DROP COLUMN|TRUNCATE|ALTER COLUMN.*TYPE)" || true)
    if [ "${danger:-0}" -gt 0 ]; then
      warn "发现 ${danger} 处破坏性迁移（DROP/TRUNCATE/改列类型）—— 升级前必须先备份数据库"
    else
      ok "未见 DROP/TRUNCATE/改列类型"
    fi

    echo "── 建议 ──"
    if [ "${overlap:-0}" -gt 0 ]; then
      warn "需要人工介入：两侧都改过 ${overlap} 个文件，冲突按试合并结果定，不按 commit 数估时"
    elif [ "${danger:-0}" -gt 0 ]; then
      warn "高风险：存在破坏性迁移，回滚可能不干净，需先 pg_dump 并确认新迁移无删列"
    elif [ "$hits" -gt 0 ]; then
      warn "中等风险：${hits} 个补丁文件需手工解冲突，预留 1–2 小时"
    else
      ok "低风险：补丁零重叠、无 channel 改动、无破坏性迁移，按 SOP §1 正常 rebase 即可"
    fi
  else
    warn "本地没有 tag ${newtag}，改用 GitHub compare API 统计"
    # 直连 → 代理兜底（NAS 直连 api.github.com 经常超时），仍失败则明确说"未取到"
    local api_json="" proxy="${LOBEHUB_PULL_PROXY:-http://127.0.0.1:7890}"
    api_json=$(curl -s -m 15 "https://api.github.com/repos/lobehub/lobehub/compare/${oldtag}...${newtag}" 2>/dev/null || true)
    if ! printf '%s' "$api_json" | grep -q '"total_commits"'; then
      log "直连 GitHub API 未取到数据，改走代理 ${proxy} ..."
      api_json=$(curl -s -m 20 --proxy "$proxy" "https://api.github.com/repos/lobehub/lobehub/compare/${oldtag}...${newtag}" 2>/dev/null || true)
    fi
    if printf '%s' "$api_json" | grep -q '"total_commits"'; then
      printf '%s' "$api_json" | python3 -c "import sys,json;d=json.load(sys.stdin);print('  commits=%s files=%s' % (d.get('total_commits','?'), len(d.get('files',[]))))"
    else
      local code
      code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' \
        "https://api.github.com/repos/lobehub/lobehub/compare/${oldtag}...${newtag}" 2>/dev/null || echo 000)
      case "$code" in
        404) warn "上游没有 tag ${newtag}（compare API 404）—— 版本号可能还没发布" ;;
        000) warn "compare API 不可达（直连与代理都失败），上游规模未知；先确认网络再重试" ;;
        *)   warn "compare API 返回 HTTP ${code}，未取到统计（tag 名或网络受限）" ;;
      esac
    fi
  fi
  echo "──────────────── 预检完成（未修改任何文件）────────────────"
}

# =============================================================================
# pull —— 仅取镜像，不部署
# =============================================================================
cmd_pull() {
  exec python3 -u "$SVC_DIR/lobehub_pull.py" "$@"
}

# =============================================================================
# verify —— 独立验收
# =============================================================================
cmd_verify() {
  # 判据分层（P1）：常态组任何时刻都必须全绿；启动期组只在 deploy 上下文校验。
  # 原因：migration pass / Gateway Started 只在启动瞬间打印一次，
  # 独立跑 verify 时必然缺失，会让同一脚本的验收结论随"什么时候跑"而漂移。
  local mode="standalone" expect_rev=""
  case "${1:-}" in
    deploy|standalone) mode="$1" ;;
    *) expect_rev="${1:-}" ;;
  esac
  local fail=0

  echo "──────────────── 验收（${mode}）────────────────"

  # 1) 容器
  local st
  st=$(container_status)
  [ -n "$st" ] && ok "容器运行中: $st" || { warn "容器未运行"; fail=1; }

  # 2) 版本
  local ver
  ver=$(deployed_version)
  [ -n "$ver" ] && ok "接口可达: $ver" || { warn "/api/version 不可达"; fail=1; }

  # 3) 迁移水位（权威判据，不是 /api/version）
  local mig
  mig=$(migration_count)
  [ -n "$mig" ] && ok "迁移水位: $mig" || { warn "迁移数读不到"; fail=1; }

  # 4) 启动期项：只在 deploy 上下文校验，独立跑显式跳过而不是报警
  if [ "$mode" = "deploy" ]; then
    if docker logs "$CONTAINER" --since 20m 2>&1 | grep -q "database migration pass"; then
      ok "database migration pass"
    else
      warn "未见 database migration pass（刚启动时才有）"
    fi
    if docker logs "$CONTAINER" --since 20m 2>&1 | grep -q "Gateway: Started successfully"; then
      ok "Gateway: Started successfully"
    else
      warn "未见 Gateway Started（同上，仅启动时打印）"
    fi
  else
    printf '  %s— 启动期项已跳过（migration pass / Gateway Started 仅 deploy 上下文校验）%s\n' "$C_DIM" "$C_RST"
  fi

  # 5) 重启次数
  local r
  r=$(restart_count)
  if [ "${r:-1}" = "0" ]; then ok "RestartCount=0"; else warn "RestartCount=$r"; fail=1; fi

  # 6) 镜像 revision
  local rev img
  img=$(current_image); rev=$(image_revision "$img")
  if [ -n "$expect_rev" ]; then
    case "$rev" in
      "${expect_rev}"*) ok "revision 匹配 ($rev)" ;;
      *) warn "revision($rev) 与期望($expect_rev) 不一致"; fail=1 ;;
    esac
  else
    printf '  revision  %s\n' "${rev:-未知}"
  fi

  # 7) 页面冒烟：登录页 SPA 资源真的可加载
  #    注意：未登录访问 / 返回 302 属正常（重定向到 /chat 或登录页），必须跟随重定向再判，
  #    否则会把一次成功部署误判为失败并触发无谓回滚。
  local code spa
  code=$(curl -sL -o /tmp/ops_home.html -w '%{http_code}' -m 20 http://127.0.0.1:3210/ 2>/dev/null || echo 000)
  if [ "$code" = "200" ]; then
    spa=$(grep -oE '"/_spa-[a-z]+/[^"]+\.js"' /tmp/ops_home.html 2>/dev/null | head -3 | tr -d '"')
    local bad=0
    while IFS= read -r a; do
      [ -z "$a" ] && continue
      local c
      c=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "http://127.0.0.1:3210$a" 2>/dev/null || echo 000)
      [ "$c" != "200" ] && bad=$((bad+1))
    done <<< "$spa"
    [ "$bad" -eq 0 ] && ok "首页与 SPA 资源均 200" || { warn "$bad 个 SPA 资源非 200"; fail=1; }
  else
    warn "首页跟随重定向后返回 $code"
    fail=1
  fi

  # 8) 数据关系可读（迁移没破坏关联）
  local rows
  rows=$(docker exec "$PG_CONTAINER" psql -U postgres -d lobe -tAc \
    "SELECT count(*) FROM topics t JOIN messages m ON m.topic_id=t.id;" 2>/dev/null | tr -d ' ' || true)
  [ -n "$rows" ] && [ "$rows" -gt 0 ] 2>/dev/null && ok "话题-消息关联可读 (${rows} 行)" || warn "关联查询异常: ${rows:-空}"

  echo "────────────────"
  if [ "$fail" -eq 0 ]; then ok "验收通过"; else warn "验收存在问题（见上）"; fi
  return "$fail"
}

# =============================================================================
# prune —— 备份保留策略（防止 backups 无限增长）
# =============================================================================
prune_backups() {
  local keep_dump="${1:-1}" keep_cfg="${2:-20}"
  [ -d "$BACKUP_DIR" ] || return 0
  local n=0 f

  # 注意：必须按 mtime 排序，不能按文件名字典序——bak 前缀各异（pre-deploy./pre-ntfy./pre-v2220.），
  # 字典序会把今天刚生成的备份排到末尾而误删。
  n=$(find "$BACKUP_DIR" -maxdepth 1 -name '*.dump' -type f 2>/dev/null | wc -l)
  if [ "$n" -gt "$keep_dump" ]; then
    find "$BACKUP_DIR" -maxdepth 1 -name '*.dump' -type f -printf '%T@\t%p\n' 2>/dev/null \
      | sort -rn | cut -f2- | tail -n +$((keep_dump + 1)) | while IFS= read -r f; do
          rm -f "$f" && printf '  清理 DB 备份 %s\n' "$(basename "$f")"
        done
    ok "DB 备份保留最近 ${keep_dump} 个（原有 ${n} 个）"
  fi

  n=$(find "$BACKUP_DIR" -maxdepth 1 -name '*.bak*' -type f 2>/dev/null | wc -l)
  if [ "$n" -gt "$keep_cfg" ]; then
    find "$BACKUP_DIR" -maxdepth 1 -name '*.bak*' -type f -printf '%T@\t%p\n' 2>/dev/null \
      | sort -rn | cut -f2- | tail -n +$((keep_cfg + 1)) | while IFS= read -r f; do
          rm -f "$f" && printf '  清理配置备份 %s\n' "$(basename "$f")"
        done
    ok "配置备份保留最近 ${keep_cfg} 个（原有 ${n} 个）"
  fi
}

cmd_prune() {
  echo "──────────────── 备份清理 ────────────────"
  du -sh "$BACKUP_DIR" 2>/dev/null | awk '{print "  清理前: "$1}'
  prune_backups "${1:-1}" "${2:-20}"
  du -sh "$BACKUP_DIR" 2>/dev/null | awk '{print "  清理后: "$1}'
}

# =============================================================================
# deploy —— 备份 → 换 tag → 重建 → 验收 → 失败回滚
# =============================================================================
cmd_deploy() {
  local new_image="" skip_backup=0 yes=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --skip-backup) skip_backup=1; shift ;;
      --yes|-y) yes=1; shift ;;
      *) new_image="$1"; shift ;;
    esac
  done
  [ -z "$new_image" ] && die "用法: lobehub-ops deploy <镜像名> [--skip-backup] [--yes]"
  docker image inspect "$new_image" >/dev/null 2>&1 || die "镜像不存在: $new_image"

  local old_image
  old_image=$(current_image)
  [ -z "$old_image" ] && die "读不到当前镜像"
  [ "$old_image" = "$new_image" ] && { warn "镜像相同，仍将重建容器（用于刷新 env）"; }

  echo "──────────────── 部署 ────────────────"
  printf '  旧镜像  %s\n  新镜像  %s\n' "$old_image" "$new_image"

  if [ "$yes" -eq 0 ]; then
    printf '  将在数秒内重建 %s（会打断在途会话）。确认请输入 yes: ' "$CONTAINER"
    local ans; read -r ans
    [ "$ans" = "yes" ] || die "已取消"
  fi

  local stamp; stamp=$(date +%Y%m%d_%H%M%S)
  mkdir -p "$BACKUP_DIR"

  # 1) 备份
  cp "$COMPOSE" "$BACKUP_DIR/docker-compose.yml.pre-deploy.$stamp.bak"
  [ -f "$ENVFILE" ] && cp "$ENVFILE" "$BACKUP_DIR/.env.pre-deploy.$stamp.bak"
  ok "compose/env 已备份 ($stamp)"

  if [ "$skip_backup" -eq 0 ]; then
    log "备份数据库（229MB 约数十秒）..."
    if docker exec "$PG_CONTAINER" pg_dump -U postgres -d lobe -Fc -f "/tmp/lobe_pre.$stamp.dump" 2>/dev/null \
       && docker cp "$PG_CONTAINER:/tmp/lobe_pre.$stamp.dump" "$BACKUP_DIR/lobe_pre.$stamp.dump" >/dev/null 2>&1; then
      local sz; sz=$(stat -c%s "$BACKUP_DIR/lobe_pre.$stamp.dump" 2>/dev/null || echo 0)
      if [ "$sz" -gt 1000000 ]; then ok "数据库备份 $(numfmt --to=iec "$sz" 2>/dev/null || echo "$sz"B)"
      else warn "备份文件偏小($sz B)，已中止"; return 1; fi
      docker exec "$PG_CONTAINER" rm -f "/tmp/lobe_pre.$stamp.dump" 2>/dev/null || true
    else
      warn "数据库备份失败，已中止（如确认无需可加 --skip-backup）"; return 1
    fi
  fi

  # 2) 基线
  local base_mig; base_mig=$(migration_count)
  state_set previous_tag "$old_image" last_deploy_at "$(date -Is)" migration_baseline "${base_mig:-0}"
  printf '  迁移基线  %s\n' "${base_mig:-未知}"

  # 3) 换 tag + 重建（绝不 down）
  sed -i "s|image: ${old_image}|image: ${new_image}|" "$COMPOSE"
  grep -n 'image: lobe-custom' "$COMPOSE" | sed 's/^/  /'
  docker compose -f "$COMPOSE" config --quiet || { warn "compose 语法错误，回滚文件"; cp "$BACKUP_DIR/docker-compose.yml.pre-deploy.$stamp.bak" "$COMPOSE"; return 1; }

  log "重建 $SERVICE ..."
  if ! docker compose -f "$COMPOSE" up -d --force-recreate --no-deps "$SERVICE" >/dev/null 2>&1; then
    warn "重建失败"; do_rollback "$old_image" "$stamp"; return 1
  fi

  # 4) 等待就绪
  log "等待服务就绪（最多 180s）..."
  local ver="" i
  for i in $(seq 1 36); do
    sleep 5
    ver=$(deployed_version)
    if echo "$ver" | grep -q '"version"'; then break; fi
  done
  echo "$ver" | grep -q '"version"' || {
    warn "180s 未就绪"
    state_set last_verify fail last_verify_at "$(date -Is)" last_verify_reason "not ready in 180s"
    do_rollback "$old_image" "$stamp"; return 1
  }
  ok "已就绪: $ver"

  # 5) 验收（失败自动回滚）
  sleep 3
  if ! cmd_verify deploy; then
    warn "验收未通过，自动回滚"
    state_set last_verify fail last_verify_at "$(date -Is)" last_verify_reason "verify deploy failed"
    do_rollback "$old_image" "$stamp"
    return 1
  fi

  # 6) 迁移不能倒退
  local new_mig; new_mig=$(migration_count)
  if [ -n "$base_mig" ] && [ -n "$new_mig" ] && [ "$new_mig" -lt "$base_mig" ]; then
    warn "迁移数倒退 $base_mig → $new_mig，回滚"
    state_set last_verify fail last_verify_at "$(date -Is)" last_verify_reason "migration regression $base_mig -> $new_mig"
    do_rollback "$old_image" "$stamp"; return 1
  fi

  state_set current_tag "$new_image" last_deploy_at "$(date -Is)" \
    migration_after "${new_mig:-0}" last_verify pass last_verify_at "$(date -Is)"
  ok "部署完成：$new_image （迁移 ${base_mig:-?} → ${new_mig:-?}）"
  prune_backups
  # 仅实际切版、验收通过且迁移水位已确认时清理。失败不回滚健康版本。
  if [[ "$old_image" != "$new_image" && "$base_mig" =~ ^[0-9]+$ && "$new_mig" =~ ^[0-9]+$ ]]; then
    python3 -u "$SVC_DIR/lobehub_image_gc.py" "$new_image" "$old_image" --apply \
      || warn "旧镜像清理未完成，详见部署日志"
  fi
  notify_ntfy "✅ LobeHub 部署成功" "$(basename "$new_image")
版本 $ver
迁移 ${base_mig:-?}→${new_mig:-?}" 4
}

do_rollback() {
  local target="$1" stamp="${2:-manual}"
  echo "──────────────── 回滚 ────────────────"
  warn "回滚到 $target"
  sed -i "s|image: lobe-custom:.*|image: ${target}|" "$COMPOSE"
  docker compose -f "$COMPOSE" config --quiet || warn "compose 语法异常，请手工检查"
  docker compose -f "$COMPOSE" up -d --force-recreate --no-deps "$SERVICE" >/dev/null 2>&1 || warn "重建失败"
  sleep 15
  local ver; ver=$(deployed_version)
  local mig; mig=$(migration_count)
  warn "回滚后：版本=$ver 迁移=$mig（迁移不回退属预期）"
  state_set last_deploy_at "$(date -Is)" last_rollback_at "$(date -Is)"
  notify_ntfy "⚠️ LobeHub 已回滚" "目标 $(basename "$target")
版本 ${ver:-不可达}
迁移 ${mig:-未知}（不回退）" 5
}

cmd_rollback() {
  local target="${1:-}"
  [ -z "$target" ] && target=$(state_get previous_tag)
  [ -z "$target" ] && die "没有可回滚的镜像（state.previous_tag 为空，请显式传目标镜像）"
  docker image inspect "$target" >/dev/null 2>&1 || die "回滚目标镜像不存在: $target"
  do_rollback "$target" "manual"
}

# =============================================================================
# env —— 安全写 .env
# =============================================================================
cmd_env() {
  [ $# -eq 0 ] && die "用法: lobehub-ops env KEY=VAL [KEY2=VAL2 ...]"
  local stamp; stamp=$(date +%Y%m%d_%H%M%S)
  cp "$ENVFILE" "$ENVFILE.bak.$stamp"
  ok ".env 已备份 (.bak.$stamp)"

  python3 - "$ENVFILE" "$@" <<'PY'
import re, sys
path, pairs = sys.argv[1], sys.argv[2:]
s = open(path).read()
changed = []
for p in pairs:
    if '=' not in p:
        print(f"跳过（格式错误）: {p}"); continue
    k, v = p.split('=', 1)
    if not re.fullmatch(r'[A-Z][A-Z0-9_]*', k):
        print(f"跳过（变量名不合法）: {k}"); continue
    if re.search(rf'^{re.escape(k)}=', s, re.M):
        s = re.sub(rf'^{re.escape(k)}=.*$', f'{k}={v}', s, flags=re.M)
        changed.append(k + "(替换)")
    else:
        s = s.rstrip('\n') + f'\n{k}={v}\n'
        changed.append(k + "(新增)")
open(path, 'w').write(s)
print("写入:", ", ".join(changed))
PY

  # 防截断：逐条回读校验长度
  local p k v line
  for p in "$@"; do
    k="${p%%=*}"; v="${p#*=}"
    line=$(grep -m1 "^${k}=" "$ENVFILE" || true)
    if [ "${line#*=}" = "$v" ]; then
      ok "$k 回读一致（${#v} 字符）"
    else
      warn "$k 回读不一致！期望 ${#v} 字符，实际 $((${#line} - ${#k} - 1)) 字符"
    fi
  done
  warn "改动需重建容器才生效: lobehub-ops deploy \$(当前镜像) --skip-backup"
}

# =============================================================================
# dispatch
# =============================================================================
cmd_log() {
  echo "──────────────── 部署记录 ────────────────"
  [ -f "$STATE_FILE" ] && cat "$STATE_FILE" || echo "  (无记录)"
  echo "──────────────── 最近备份 ────────────────"
  ls -1t "$BACKUP_DIR" 2>/dev/null | head -8 | sed 's/^/  /' || echo "  (无)"
}

usage() {
  sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
}

main() {
  local cmd="${1:-}"; shift || true

  # 写操作串行化：两个 deploy/rollback 同时改 compose 与 state 会互相破坏
  case "$cmd" in
    pull|deploy|rollback|env|prune)
      command -v flock >/dev/null 2>&1 || die "缺少命令: flock（util-linux）"
      exec 9>"$SVC_DIR/.lobehub-ops.lock"
      flock -n 9 || die "另一个 lobehub-ops 写操作正在运行（锁: $SVC_DIR/.lobehub-ops.lock）"
      ;;
  esac

  case "$cmd" in
    status)   cmd_status "$@" ;;
    doctor)   cmd_doctor "$@" ;;
    check)    cmd_check "$@" ;;
    pull)     cmd_pull "$@" ;;
    deploy)
      # 部署输出同时落盘：工具通道中断（如 tool_result_missing）时仍可事后取证
      mkdir -p "$BACKUP_DIR"
      local deploy_log="$BACKUP_DIR/deploy.$(date +%Y%m%d_%H%M%S).log"
      cmd_deploy "$@" 2>&1 | tee -a "$deploy_log"
      local rc=${PIPESTATUS[0]}
      printf '  部署日志  %s\n' "$deploy_log"
      exit "$rc"
      ;;
    verify)   cmd_verify "$@" ;;
    rollback) cmd_rollback "$@" ;;
    env)      cmd_env "$@" ;;
    log)      cmd_log "$@" ;;
    prune)    cmd_prune "$@" ;;
    ""|-h|--help|help) usage ;;
    *) die "未知命令: $cmd（可用: status doctor check pull deploy verify rollback env log prune）" ;;
  esac
}

main "$@"
