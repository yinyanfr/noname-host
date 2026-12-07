# 设计边界

- 设计背景见 `plan.md`，实际命令和限制以 `README.md`、代码为准。基于当前上游 https://github.com/libnoname/noname ，不参考或依赖旧 fork。
- 本仓库只维护托管环境、更新器和最小适配层，不纳入完整游戏源码，不长期维护整份上游文件的修改副本。
- 镜像与游戏解耦：容器启动时按正式 release 获取/更新持久化游戏文件，不追踪 `main`，不把更新仅做成镜像构建步骤；游戏与大厅必须来自同一 release。
- 第一版限定独立域名根路径、单实例、启动时更新；不做热更新、房间持久化或完整离线游戏。大厅重启会断开对局。
- HTTPS/WSS 的 TLS 由外部代理处理；内部大厅使用 WS，经 `/ws` 转发，不为加证书修改上游大厅源码。
- 适配优先用上游配置或独立扩展，其次才是带结构断言、幂等检查和结果验证的小补丁；不全局替换 WebSocket。
- 更新在 staging 完成校验、适配和探测后再发布，不覆盖正在使用的目录；latest 更新失败保留旧版，显式固定版本失败不得静默运行其他版本。
- 默认只读提供游戏文件，不公开文件写入/删除接口；浏览器 IndexedDB/localStorage 与服务端游戏 volume 是不同的持久化边界。

# 上游兼容性陷阱

- 已核实基线为 `v1.11.6.2`：游戏在 `apps/core`，大厅在 `packages/server`，JIT 在 `packages/jit`。实施时重新确认目标 release，不沿用旧 `game/server.js` 路径。
- 客户端已支持 WSS；通过独立模块设置 `lib.hallURL`，保留用户 `last_ip`/大厅设置优先级。大厅默认 8082，但本项目为子进程分配动态 loopback 端口。
- `v1.11.6.2` full 包不含大厅。更新器按游戏 `game/build-info.json` 的 commit 校验同 release 源码，仅构建 `packages/server`，不安装上游 workspace。
- full 包实际依赖 `node_modules/.pnpm/` 内的浏览器模块；不能一律禁止所有点目录或所有 node_modules。只读文件查询 API 也是上游浏览器初始化所需。
- 该 release 的 HTML 有裸 `src="vue"`，浏览器不会应用 import map；适配器将其解析到已有映射。不要为此修改 Vue 或复制游戏入口。
- JIT worker 参与模块编译，不可用普通 PWA worker 覆盖，也不要注册同 scope 的第二套 worker 抢控制权。
- 上游代码产物不带内容 hash，不能统一设置长期 immutable 缓存；PWA 第一版只要求安装与正常更新，不预缓存整个游戏。
- 当前 JIT 对扩展请求有主机名限制，自定义域名下 TS/Vue 扩展编译尚未保证；不要把 worker 就绪等同于所有扩展可用。

# 开发与验证

- Node 24，`npm ci --ignore-scripts`；`npm run check` 检查格式，`npm test` 运行小型夹具测试，无需下载游戏。聚焦更新测试：`node --test --test-timeout=30000 test/updater.test.js`。
- `npm start` 从 `src/cli.js` 进入启动更新；`npm start -- install` 只安装，`npm start -- serve` 跳过网络启动 current。本项目无单独 build 步骤；`docker build -t noname-host:dev .` 验证镜像。
- `npm run test:browser` 需要已运行的真实游戏及 Playwright Chromium；用 `SMOKE_URL` 指定地址，不属于普通测试，也不替代完整对局和手机安装验收。
- `src/updater/` 管理下载/安装事务，`src/runtime/` 管理静态服务、只读 API、WS 转发及子进程，`src/adapters/` 管理受检 HTML 适配。
- `/data/state.json` 是 current/previous 的原子引用，不是 symlink；volume 锁保持至进程退出。回退/安装操作须先停止现有实例；`status` 可并行读取。
- 改动适配或大厅打包依赖时递增 `src/adapters/index.js` 的 `adapterVersion`，否则已有安装会复用旧产物。不要修改 current 中的游戏文件。
- 大厅传输适配须处理每个 WS 连接的 `error`，超限消息或非法帧只能断开违规连接，不能使大厅进程退出。固定版本离线复用须查找全部兼容保留安装，探测成功后才发布引用。
- 首次启动可能受 GitHub 匿名 API 限流影响；支持 `GITHUB_TOKEN`，不得将其传给大厅或输出到页面/日志。历史安装及下载暂不自动清理，注意磁盘空间。
