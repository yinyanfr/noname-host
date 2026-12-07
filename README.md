# noname-host

无名杀上游仓库：[libnoname/noname](https://github.com/libnoname/noname)。

无名杀的独立 Docker 托管层：启动时获取上游正式 release，提供只读网页、同源 WSS 大厅及 PWA 安装配置。不 fork 游戏，不追踪上游 `main`。

**重启自动更新游戏：**默认 `RELEASE_TAG=latest` 时，容器每次启动或重启都会检查上游最新正式 release；发现新版本后自动下载、校验并安装，无需重新构建或拉取托管镜像。更新仅在启动时进行，重启会中断对局；更新失败时保留并使用通过探测的兼容旧版，首次安装失败则退出。固定 `RELEASE_TAG` 后不会自动升级到其他版本。

## 使用 GHCR 镜像部署（推荐）

`main` 每次推送并通过检查后，GitHub Actions 自动构建并发布 `linux/amd64`、`linux/arm64` 镜像：

```sh
docker pull ghcr.io/yinyanfr/noname-host:latest
```

`latest` 跟随本项目 main；也可使用 `sha-<完整 Git commit>` 标签固定托管层版本。镜像不包含游戏，游戏版本由 `RELEASE_TAG` 单独控制。公开镜像无需登录 GHCR。

### 完整 Docker Compose 示例

无需克隆仓库或在终端 `export` 变量。将以下内容保存为 `compose.yaml`（仓库内也提供 [`deploy/compose.ghcr.yaml`](deploy/compose.ghcr.yaml)），直接修改 `environment` 中的配置：

```yaml
services:
  game:
    image: ghcr.io/yinyanfr/noname-host:latest
    init: true
    restart: unless-stopped
    environment:
      PUBLIC_URL: https://noname.yinyan.fr
      RELEASE_TAG: latest
      # 可选：遇到 GitHub API 限流时填写只读 token，不要提交真实 token。
      GITHUB_TOKEN: ""
    volumes:
      - game-data:/data
    ports:
      - "127.0.0.1:20826:8080"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    read_only: true
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=64m

volumes:
  game-data:
```

`PUBLIC_URL` 必须与实际 HTTPS 域名一致；`20826` 是示例宿主机端口，使用前确认未占用。仅绑定 loopback，不直接暴露游戏 HTTP。首次安装需要下载约 **1.13 GiB**，volume 至少预留 **8 GiB**。

```sh
docker compose pull
docker compose up -d
docker compose logs -f game
```

宿主机 Nginx 示例（如已有同域名配置，应修改原配置，不能重复添加）：

```nginx
server {
    listen 80;
    server_name noname.yinyan.fr;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name noname.yinyan.fr;
    ssl_certificate /etc/nginx/ssl/yinyan.fr/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/yinyan.fr/key.pem;

    location / {
        proxy_pass http://127.0.0.1:20826;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 130s;
        proxy_send_timeout 130s;
        proxy_buffering off;
    }
}
```

证书由宿主机维护，不挂载到容器。执行 `sudo nginx -t` 成功后再 `sudo systemctl reload nginx`；等待容器日志出现 `Ready`，访问 `https://noname.yinyan.fr`，大厅通过同域 `/ws` 使用 WSS。

更新托管镜像（会中断对局）：

```sh
docker compose pull
docker compose up -d
```

仅更新游戏时执行 `docker compose restart game`。固定游戏版本时直接修改 Compose 的 `RELEASE_TAG`，再执行 `docker compose up -d`。

## 从源码部署

需要 Docker Compose，独立域名及 HTTPS。首次下载当前完整游戏包约 **1.13 GiB**；建议为 volume 至少预留 **8 GiB**，后续版本与缓存会继续占用空间。

```sh
cp .env.example .env
```

编辑 `.env` 中的 `PUBLIC_URL`，例如 `https://noname.example.com`。它必须是域名根地址，不能带子路径。首次初始化访问 GitHub API 较多；遇到 403/限流，可设置只用于读取公开仓库的 `GITHUB_TOKEN`。不要提交 token。

### 已有 HTTPS 反向代理

```sh
docker compose up -d --build
docker compose logs -f game
```

代理到 `127.0.0.1:8080`，同时转发 WebSocket Upgrade；Nginx 示例见 [`deploy/nginx.conf.example`](deploy/nginx.conf.example)。容器只映射宿主机 loopback HTTP 端口，外网访问由你的 HTTPS 代理提供。

### 宿主机 Nginx + 已有证书

无需使用 Caddy，也无需将证书挂载到游戏容器。访问链路为：

```text
浏览器 HTTPS/WSS → 宿主机 Nginx（已有证书）→ 127.0.0.1:8080
```

在 `.env` 设置 `PUBLIC_URL=https://noname.example.com`，然后使用默认 Compose 启动：

```sh
docker compose up -d --build
docker compose logs -f game
```

在宿主机 Nginx 中配置以下内容，替换域名和证书路径：

```nginx
server {
    listen 80;
    server_name noname.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name noname.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_read_timeout 130s;
        proxy_send_timeout 130s;
        proxy_buffering off;
    }
}
```

如果已有该域名的 HTTPS `server` 块，只需在其中配置上述 `location /`，保留原有证书配置，不要重复创建同域名的 `server` 块。若修改了 `.env` 的 `LOCAL_PORT`，也需相应修改 `proxy_pass` 端口。

检查配置并重载（以使用 systemd 的服务器为例）：

```sh
sudo nginx -t
sudo systemctl reload nginx
```

等待游戏日志出现 `Ready` 后，访问 `https://noname.example.com`。大厅自动使用 `wss://noname.example.com/ws`，无需额外开放大厅端口；证书续期仍由服务器原有机制负责。

### 由 Caddy 自动管理 HTTPS

将域名 DNS 指向服务器，开放 80/443，并在 `.env` 设置与 `PUBLIC_URL` 一致的 `SITE_DOMAIN`：

```sh
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d --build
```

需要支持 `!reset` 的 Compose（2.24.4 或以上）。此模式仅 Caddy 发布端口。初始化下载期间暂时无法访问游戏，查看 game 日志等待 `Ready`。

### 联机与 PWA

- 打开站点，进入“联机”模式；地址默认使用本站 `/ws`，例如 `wss://noname.example.com/ws`。
- 用户保存的 `last_ip` 和自定义大厅设置优先，不会被覆盖；需要时手动填入完整 WSS 地址。
- Chrome/Android 使用浏览器的安装入口；iOS Safari 使用“分享 → 添加到主屏幕”。安装入口由平台决定，不能保证自动弹窗。
- PWA manifest 请求横屏（`orientation: landscape`）及全屏（`display: fullscreen`）；仅在支持的平台以安装应用方式启动时生效，不保证普通浏览器标签页或 iOS 强制横屏、全屏。
- 保留上游 JIT Service Worker，不安装第二套 worker，不全量缓存音频/图片，也不承诺离线游戏。

## 更新、固定版本与回退

默认 `RELEASE_TAG=latest`。**每次启动**查询最新非预发布 release，不会在运行中主动更新。发现新 release 后先在 staging 校验、适配、编译同版大厅并探测，再切换版本。重启会断开正在进行的对局，大厅房间不持久化。

```sh
# 在合适的停机时间检查新游戏版本，不需要重建镜像
docker compose restart game

# 查看安装状态（只读，可在服务运行时执行）
docker compose exec game node src/cli.js status
```

固定版本：在 `.env` 设置 `RELEASE_TAG=v1.11.6.2`，然后运行 `docker compose up -d` 重新创建服务。已安装且兼容的固定版本可离线启动，包括 previous 和更早保留的安装；验证、探测成功后才切换引用。未安装的固定版本失败会退出，不悄悄运行另一个版本。

适配版本升级后，旧适配产物不再兼容，需要联网重新准备安装。当前适配版本为 3，包含 WebSocket 连接错误隔离，避免超限消息导致整个大厅退出。

latest 更新失败但已有兼容、通过探测的版本时，记录原因并继续使用旧版。首次初始化失败则退出重试。

离线回退（先停止服务以释放 volume 锁）：

```sh
docker compose stop game
docker compose run --rm --no-deps game node src/cli.js rollback
```

然后将 `RELEASE_TAG` 设置为回退后的 tag，再执行 `docker compose up -d`。否则 latest 模式下次启动可能再次尝试新版。`rollback` 交换 current/previous，不下载文件。

也可通过 `node src/cli.js serve` 只启动当前已安装版本、完全跳过网络检查；`install` 只准备安装，不持续运行。

### 持久化与限制

- `game-data` volume 的 `state.json` 是原子更新的版本引用，包含 `current`、`previous` 和最近失败原因；实际安装位于 `versions/<id>/`。
- `downloads/` 保存经过校验的 zip，`staging/` 是未发布的候选安装。中断后只清理 staging 下本项目的临时安装目录。
- 第一版保留已安装版本和下载缓存，**不自动清理历史版本**。定期查看 volume 空间；不要删除 state 指向的版本。旧数据清理应在停机和备份后进行。
- 同一 volume 只允许一个运行实例；锁在整个进程生命周期内保持。异常终止后可能要等待约 30 秒才能重新取得锁。
- 游戏配置、录像等浏览器数据位于该站点的 IndexedDB/localStorage，不在 Docker volume。更换域名或协议会改变浏览器存储来源。
- 服务端文件只读；`checkFile`、`getFileList`、`readFile`、`readFileAsText` 仅能访问网页公开目录，写入/删除接口一律拒绝。需要服务器写文件的扩展、在线更新或导入功能不在第一版支持范围。
- 当前上游 JIT 只处理特定本地主机名下的扩展请求；自定义域名上的 TS/Vue 扩展编译不是本项目已保证的能力。不会为离线/PWA 改写该 worker。
- 仅支持根路径部署。没有强制登录、房间访问控制或抗滥用保障；公开部署应在入口代理配置适合自己的访问策略。

镜像不含游戏文件。Node/依赖安全更新、上游大厅依赖变化或适配层更新仍需重建镜像；“镜像稳定”不意味着无需维护。

## 本地开发与验证

Node.js 24：

```sh
npm ci --ignore-scripts
npm run check
npm test

# localhost 允许 HTTP；首次启动仍会下载完整正式 release
PUBLIC_URL=http://localhost:8080 DATA_DIR=./data npm start
```

依赖固定在 `package-lock.json`。没有单独的本项目构建步骤；大厅使用固定 esbuild 和 ws 从对应 release 的 commit 构建，**不安装上游 workspace，也不运行上游 npm 脚本**。大厅的 ws 传输适配约束 loopback 监听、16 MiB 消息上限，并隔离连接错误，不修改房间/协议逻辑。

```sh
# 聚焦验证
node --test --test-timeout=30000 test/updater.test.js
node --test --test-timeout=30000 test/runtime.test.js

# 实际游戏运行后，另开终端验证双浏览器加载和大厅连接
npx playwright install chromium
SMOKE_URL=http://localhost:8080 npm run test:browser

docker build -t noname-host:dev .
```

常规测试使用小型 zip 和 mock GitHub，不下载完整游戏。真实浏览器 smoke 不等于完成对局，也不替代 Android/iOS 真机安装验收。

GitHub Actions 的 `Real release smoke` 可手动触发：从空 volume 获取指定正式 release，再运行真实 Chromium smoke。测试自签名本地 HTTPS 时可额外设置 `SMOKE_IGNORE_HTTPS_ERRORS=1`；不要用此选项替代生产证书验证。

## 架构

```text
HTTPS/WSS → 外部 TLS 代理 → HTTP :8080
                           ├─ /ws → loopback 上游大厅（动态端口）
                           ├─ /host/* → PWA 与默认大厅配置
                           ├─ /healthz → 文件/大厅协议就绪检查
                           └─ /* → 当前 release 网页资源及只读查询
```

运行配置：

| 变量           | 默认值                      | 说明                                           |
| -------------- | --------------------------- | ---------------------------------------------- |
| `PUBLIC_URL`   | `http://localhost:8080`     | 公网站点 origin；非 localhost 必须 HTTPS       |
| `RELEASE_TAG`  | `latest`                    | 正式 release tag，不接受分支名作为源码更新依据 |
| `GITHUB_TOKEN` | 空                          | 可选，只发往 GitHub API，不传给大厅子进程      |
| `DATA_DIR`     | 本地 `./data`；镜像 `/data` | 持久化目录                                     |
| `PORT`         | `8080`                      | HTTP 监听端口；Compose/健康检查按 8080 配置    |
| `HOST`         | `0.0.0.0`                   | HTTP 监听地址                                  |
| `LOCAL_PORT`   | `8080`                      | 仅 Compose 的宿主机 loopback 映射端口          |

上游兼容性基线：`v1.11.6.2`。必要结构变化会阻止新版发布，避免无声地产生坏补丁。完整设计见 [`plan.md`](plan.md)。

## 开源出处

游戏来自 [libnoname/noname](https://github.com/libnoname/noname)，保留发布包中的 LICENSE、README 和源文件。本项目不包含旧 fork；PWA 图标由 `src/runtime/icons.js` 自行生成。每个安装的 `install.json` 记录上游 commit、源码链接、release 和 SHA-256；大厅源码保存在该安装的 `source/` 中。修改及分发时请遵守相应许可证。
