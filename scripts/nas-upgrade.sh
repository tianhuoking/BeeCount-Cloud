#!/usr/bin/env bash
# BeeCount Cloud 一键升级脚本（飞牛 NAS / docker compose 源码构建部署）
#
# 做的事，按顺序：
#   0. 先查远端 commit，和 .src-rev 比对 —— 一致就直接退出（秒级，不下载不构建）
#   1. 备份 /data/beecount.db（容器在跑就用 sqlite 的 backup API，避免拷到半截 WAL）
#   2. 给当前镜像打 beecount-cloud:prev，作为回滚点
#   3. 从 fork 下载源码 tarball（三个镜像地址依次尝试）
#   4. 用新源码替换 src/，旧源码留成 .src-old
#   5. build + up -d；任何一步失败自动回滚源码与镜像
#   6. 等 health=healthy，比对镜像创建时间，调 /api/v1/version 确认存活
#
# 用法：
#   ./upgrade.sh                      # 有更新才升级，无更新秒退
#   ./upgrade.sh --check              # 只查有没有更新，不做任何改动
#   ./upgrade.sh --force              # 无视版本比对，强制重建（脚本自己也改过时用）
#   BEECOUNT_BRANCH=feat/x ./upgrade.sh
#   BEECOUNT_DIR=/path ./upgrade.sh   # 换部署目录
set -Eeuo pipefail

DIR="${BEECOUNT_DIR:-/vol1/1000/docker/beecount-cloud}"
REPO="${BEECOUNT_REPO:-tianhuoking/BeeCount-Cloud}"
BRANCH="${BEECOUNT_BRANCH:-main}"
SERVICE="beecount-cloud"
IMAGE="beecount-cloud:local"
HEALTH_URL="${BEECOUNT_HEALTH_URL:-http://127.0.0.1:8869/api/v1/version}"
REV_FILE=".src-rev"

FORCE=0
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    -f|--force) FORCE=1 ;;
    -c|--check) CHECK_ONLY=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数: $arg（可用：--force / --check）" >&2; exit 2 ;;
  esac
done

cd "$DIR"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\n[x] %s\n' "$*" >&2; exit 1; }

[[ -f docker-compose.yml ]] || die "在 $DIR 找不到 docker-compose.yml"
command -v sudo >/dev/null || die "需要 sudo（docker.sock 权限）"

# ---------- 0. 版本探测：没新提交就不下载、不构建 ----------
# 拉整包源码在跨境链路上要几十秒，构建又要 1~2 分钟；而"有没有更新"
# 只需要一个几百字节的 commit 查询。
remote_rev() {
  local url sha
  for url in \
    "https://gh-proxy.com/https://api.github.com/repos/$REPO/commits/$BRANCH" \
    "https://api.github.com/repos/$REPO/commits/$BRANCH"; do
    sha="$(curl -fsSL --connect-timeout 8 --max-time 25 "$url" 2>/dev/null \
      | grep -o '"sha"[[:space:]]*:[[:space:]]*"[0-9a-f]\{40\}"' \
      | head -n1 \
      | sed 's/.*"\([0-9a-f]\{40\}\)"/\1/')"
    # 必须用 grep -o 取第一个 "sha"。换成 sed 's/.*"sha".../p' 是贪婪匹配,
    # 会命中 JSON 里最后一个 sha(父提交),版本比对会永远错位。
    [[ -n "$sha" ]] && { echo "$sha"; return 0; }
  done
  return 1
}

LOCAL_REV="$(cat "$REV_FILE" 2>/dev/null || echo none)"
REMOTE_REV="$(remote_rev || true)"

if [[ -z "$REMOTE_REV" ]]; then
  say "远端版本探测失败（网络），跳过比对，按完整升级继续"
elif [[ "$REMOTE_REV" == "$LOCAL_REV" && $FORCE -eq 0 ]]; then
  say "已是最新：$BRANCH @ ${REMOTE_REV:0:8}，无需下载与重建"
  echo "如需强制重建：./upgrade.sh --force"
  exit 0
else
  say "发现更新：${LOCAL_REV:0:8} -> ${REMOTE_REV:0:8}"
fi

if [[ $CHECK_ONLY -eq 1 ]]; then
  [[ -n "$REMOTE_REV" ]] || die "无法探测远端版本"
  echo "仅检查模式，未做任何改动"
  exit 0
fi

# ---------- 1. 备份数据库 ----------
say "备份 /data/beecount.db -> data/beecount.db.bak"
if sudo docker compose ps --status running --services 2>/dev/null | grep -qx "$SERVICE"; then
  sudo docker compose exec -T "$SERVICE" python - <<'PY'
import sqlite3
src = sqlite3.connect('/data/beecount.db')
dst = sqlite3.connect('/data/beecount.db.bak')
src.backup(dst)
dst.close()
src.close()
print('sqlite backup ok')
PY
else
  sudo cp -a data/beecount.db data/beecount.db.bak
  echo "container stopped, copied file directly"
fi

# ---------- 2. 记录旧镜像 ----------
OLD_CREATED="$(sudo docker inspect "$IMAGE" --format '{{.Created}}' 2>/dev/null || echo none)"
sudo docker tag "$IMAGE" "${SERVICE}:prev" 2>/dev/null || true

rollback() {
  say "回滚：恢复 .src-old 源码与 ${SERVICE}:prev 镜像"
  if [[ -d .src-old ]]; then
    rm -rf src && mv .src-old src
  fi
  sudo docker tag "${SERVICE}:prev" "$IMAGE" 2>/dev/null || true
  sudo docker compose up -d || true
}

# ---------- 3. 下载源码 ----------
say "下载 $REPO@$BRANCH"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ok=0
for base in \
  "https://gh-proxy.com/https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
  "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
  "https://ghfast.top/https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH"; do
  echo "  try $base"
  rm -f "$TMP/src.tar.gz"
  # --retry-all-errors 才有意义:跨境链路常见 "连接被重置/提前断开",
  # 而 curl 在这种情况下的退出码不一定非零、-f 只判断 HTTP 状态。
  if curl -fL --connect-timeout 15 --retry 3 --retry-all-errors --retry-delay 3 \
       -o "$TMP/src.tar.gz" "$base"; then
    if gzip -t "$TMP/src.tar.gz" 2>/dev/null; then
      ok=1
      break
    fi
    echo "  [!] 下载不完整（gzip 校验失败），换下一个源"
  fi
done
[[ $ok -eq 1 ]] || die "源码下载失败或不完整（三个地址都试过），检查 NAS 出网"
echo "  包大小: $(du -h "$TMP/src.tar.gz" | cut -f1)"
tar -xzf "$TMP/src.tar.gz" -C "$TMP" --strip-components=1
[[ -f "$TMP/Dockerfile" ]] || die "包内没有 Dockerfile，下载内容不对"

# ---------- 4. 替换 src ----------
say "替换 src/（旧的保留为 .src-old，升级成功后确认无误可手动删）"
rm -rf .src-new .src-old
cp -a "$TMP" .src-new
mv src .src-old
mv .src-new src

# ---------- 5. 构建 + 启动 ----------
say "构建镜像（首次或代码有变化时会有实际 build 步骤，0.0s 说明代码没变）"
if ! sudo docker compose build; then
  rollback
  die "构建失败，已回滚"
fi

say "启动容器"
if ! sudo docker compose up -d; then
  rollback
  die "启动失败，已回滚"
fi

# ---------- 6. 校验 ----------
say "等待健康检查"
st="unknown"
for i in $(seq 1 30); do
  st="$(sudo docker inspect --format '{{.State.Health.Status}}' "$SERVICE" 2>/dev/null || echo unknown)"
  echo "  poll $i health=$st"
  [[ "$st" == "healthy" ]] && break
  sleep 2
done
[[ "$st" == "healthy" ]] || die "容器未变 healthy，先看 sudo docker compose logs --tail 80 $SERVICE"

NEW_CREATED="$(sudo docker inspect "$IMAGE" --format '{{.Created}}')"
say "镜像创建时间"
echo "  old: $OLD_CREATED"
echo "  new: $NEW_CREATED"
if [[ "$NEW_CREATED" == "$OLD_CREATED" ]]; then
  echo "  [!] 时间未变：源码与上次一致，本次只是原地重启"
fi

say "接口校验"
curl -fsS "$HEALTH_URL" && echo

say "升级完成"
if [[ -n "$REMOTE_REV" ]]; then
  echo "$REMOTE_REV" > "$REV_FILE"
  echo "版本标记已写入 $REV_FILE（${REMOTE_REV:0:8}），下次检查会据此秒退"
fi
echo "回滚命令：sudo docker tag ${SERVICE}:prev $IMAGE && sudo docker compose up -d"
echo "旧源码在 $DIR/.src-old，确认无问题后：sudo rm -rf $DIR/.src-old"
