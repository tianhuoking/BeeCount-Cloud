#!/usr/bin/env bash
# BeeCount Cloud 一键升级脚本（飞牛 NAS / docker compose 源码构建部署）
#
# 做的事，按顺序：
#   1. 备份 /data/beecount.db（容器在跑就用 sqlite 的 backup API，避免拷到半截 WAL）
#   2. 给当前镜像打 beecount-cloud:prev，作为回滚点
#   3. 从 fork 下载源码 tarball（三个镜像地址依次尝试）
#   4. 用新源码替换 src/，旧源码留成 .src-old
#   5. build + up -d；任何一步失败自动回滚源码与镜像
#   6. 等 health=healthy，比对镜像创建时间，调 /api/v1/version 确认存活
#
# 用法：
#   ./upgrade.sh                      # 默认 /vol1/1000/docker/beecount-cloud + main 分支
#   BEECOUNT_BRANCH=feat/x ./upgrade.sh
#   BEECOUNT_DIR=/path ./upgrade.sh   # 换部署目录
set -Eeuo pipefail

DIR="${BEECOUNT_DIR:-/vol1/1000/docker/beecount-cloud}"
REPO="${BEECOUNT_REPO:-tianhuoking/BeeCount-Cloud}"
BRANCH="${BEECOUNT_BRANCH:-main}"
SERVICE="beecount-cloud"
IMAGE="beecount-cloud:local"
HEALTH_URL="${BEECOUNT_HEALTH_URL:-http://127.0.0.1:8869/api/v1/version}"

cd "$DIR"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\n[x] %s\n' "$*" >&2; exit 1; }

[[ -f docker-compose.yml ]] || die "在 $DIR 找不到 docker-compose.yml"
command -v sudo >/dev/null || die "需要 sudo（docker.sock 权限）"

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
  "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
  "https://gh-proxy.com/https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
  "https://ghfast.top/https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH"; do
  echo "  try $base"
  if curl -fL --connect-timeout 15 --retry 2 -o "$TMP/src.tar.gz" "$base"; then ok=1; break; fi
done
[[ $ok -eq 1 ]] || die "源码下载失败（三个地址都不通），检查 NAS 出网"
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
echo "回滚命令：sudo docker tag ${SERVICE}:prev $IMAGE && sudo docker compose up -d"
echo "旧源码在 $DIR/.src-old，确认无问题后：sudo rm -rf $DIR/.src-old"
