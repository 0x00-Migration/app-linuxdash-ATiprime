# linux-dash for Dopame OS

linux-dash（服务器监控面板）迁移为 Dopame OS 应用：装上就能用，核心面板的数据由后端直接读
`/proc` 采集，页面与 WebSocket 全部由应用自身提供，不依赖外网、不套远程网页。

## 原项目

- 上游：https://github.com/tariqbuilds/linux-dash
- 版本：v2.0.0（迁移基准 commit: `186a802ea76e8bfcab7e8e7ebc533b74f80306fc`）
- 许可证：MIT（见 `vendor/linux-dash/LICENSE.md`，同一份也随应用发布在 `public/vendor/linux-dash/`）

## 改了什么、为什么

1. **后端从 Express 换成单文件 `server.ts`**：平台要求单入口、不对外开 TCP 端口。`node:http`
   起服务并 `listen(3000)`，运行时把它改写成应用私有 socket；页面用同源相对路径或
   `localhost:3000` 访问。原 Express + `websocket` 包的两个依赖都不再需要。
2. **数据采集从 bash 脚本改为直接读 `/proc`**：干净验收环境里没有 `lscpu / ps / df / free`
   等命令，脚本会吐出非法 JSON 让前端 `JSON.parse` 崩掉。`src/collectors/` 用 JS 读
   `/proc/cpuinfo`、`/proc/stat`、`/proc/meminfo`、`/proc/mounts`、`/proc/diskstats`、
   `/proc/net/*`、`/proc/<pid>/*` 等；`df` 的容量用 `statfs()` 算。每个模块取不到数据
   就返回面板能吃的空值（`[]` / `{}`），单个面板失败不会拖垮整页。
3. **保留 bash 脚本作兜底**：`public/vendor/linux-dash/linux_json_api.sh` 随应用发布，
   原生实现覆盖不到的模块（`scheduled_crons`、`cron_history`、`docker_processes`、
   `pm2_stats`、`redis`、`memcached`、`ping`、`recent_account_logins` 等）会尝试调用它，
   环境里没有 bash/命令时安静地返回空，面板显示 "No data"。
4. **前端只改 `index.html`，226 KB 的 `linuxDash.min.js` 原样保留**：
   - 删掉 Google Fonts 和 html5shim 两个外网资源，首屏不再等网络；
   - 加 WebSocket 地址垫片：前端按 `location.hostname + ':' + location.port` 拼地址，
     在 Dopame 上是 `ws://acde.local`（无端口，落到静态服务），垫片统一改到
     `ws://localhost:3000/`；
   - 补可读名字：图标按钮（收起/展开、加宽、刷新）、表格搜索框加 `aria-label`，
     图表 canvas 加 `role="img"` 与按面板标题生成的 `aria-label`。
5. **WebSocket 推送代替"问一次"**：表格与键值面板原本只请求一次，现在后端对每个已订阅
   模块每秒推一次（图表自己按 `refresh-rate` 重发时不再重复推），所以进程列表、内存明细
   这类静态表格也会自己刷新。HTTP 兜底路径 `/server/?module=<name>` 保持上游格式。

## 随包带的 / 现场安装的服务

- 无外部服务、无数据库、无 Docker；只读 `/proc`、`/sys`、`/etc`，不写文件。
- 无原生模块，后端由 acdev 打成单文件，Dopame OS 上用 Bun 运行（Node.js 亦可）。
- 随包资源：`public/`（页面、CSS、JS）与 `public/vendor/linux-dash/`（上游脚本 + MIT 许可证）。

## 核心功能验证步骤

1. 打开应用 → 首页 `system status` 显示 RAM 使用率、CPU 平均负载、CPU 使用率、
   RAM/CPU 进程榜、磁盘分区。
2. 等 1–2 秒 → 图表数值与进程列表自己变化（不点刷新）。
3. 点顶部导航 `system status / basic info / network / accounts / apps` → 对应分组的面板
   正常渲染，切回来仍继续刷新。
4. `basic info` 里可对照 `free -m`、`df -h`、`top` 检查内存、磁盘、进程数字。

## 开发与构建

```sh
acdev dev        # 打开窗口，改代码自动重建（需要 Bun 1.4+ 在 PATH 上）
acdev check      # 配置与入口检查
acdev build      # 产物在 .acde/：web/（页面）+ backend/server.js
bun tools/probe.ts memory_info cpu_info   # 不需要窗口，直接打印每个模块的采集结果
```

## 用了哪些 AI 工具

- 豆包（Doubao）办公模式 Agent：按 `MIGRATION-BRIEF.md` 完成结构改造、`server.ts` 与
  全部 `/proc` 采集器、前端垫片与无障碍补丁、README；并在 Linux 云主机上用
  `tools/probe.ts` 对照 `free -m` / `df -h` / `top` 校验采集结果。
