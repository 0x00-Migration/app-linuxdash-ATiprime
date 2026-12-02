# linux-dash for Dopame OS

linux-dash（服务器监控面板）迁移为 Dopame OS 应用：装上就能用，核心面板的数据由后端直接读
`/proc` 采集，页面与 WebSocket 全部由应用自身提供，不依赖外网、不套远程网页。

![在 Ubuntu 22.04 上直接 `bun server.ts` 跑出来的真实数据，含底部四张新增卡片](docs/screenshot.png)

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
   模块约每 4 秒推一次（订阅端 3.5 秒没再请求才补推，图表自己按 `refresh-rate` 重发时不重复推），
   所以进程列表、内存明细这类静态表格也会自己刷新。HTTP 兜底路径 `/server/?module=<name>`
   保持上游格式。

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
5. 页面底部三张新增卡片（见「加分项」）每 4 秒自己刷新一次。

## 加分项

### 1. 总管 AI 能操作界面（无障碍）

页面在运行时按面板标题自动补语义（`public/index.html` 里的 `decorate()`），不依赖改上游
bundle：

- `nav-bar` 变成 `role="navigation"` 导航地标，当前分组带 `aria-current="page"`；
- 每个面板变成 `role="region"`，用面板标题（`aria-labelledby`）命名；
- 图标按钮（收起/加宽/刷新）都有可读名字，收起按钮带 `aria-expanded` 并在点击时更新；
- 图表 `canvas` 有 `role="img"` 与「面板名 + chart」的名字，表格有 `aria-label` 与
  `th scope="col"`，搜索框有 `aria-label`；
- 健康检查卡片是 `aria-live="polite"`，数值变化会被读出来。

用 `acdev inspect` 看到的元素树与 `acdev act w1.x click` 的点击路径就是这套语义。

### 2. 总管 AI 能调用声明的功能（5 个 action）

声明在 `acde.config.jsonc` 的 `actions`，由 `public/index.html` 通过 `acde:actions`
模块的 `handle()` 应答（动态 import，运行时没有该模块时页面照常工作）。

| action | 作用 | 调用 |
| --- | --- | --- |
| `read_metric` | 读任意一个 linux-dash 模块（如 `cpu_utilization`） | `acdev action linuxdash read_metric '{"module":"current_ram"}'` |
| `read_health` | 读内存/负载/磁盘/swap 的阈值判定 | `acdev action linuxdash read_health '{}'` |
| `list_listening_ports` | 监听中的 TCP 端口 + 进程 | `acdev action linuxdash list_listening_ports '{}'` |
| `switch_view` | 切到某个分组 | `acdev action linuxdash switch_view '{"view":"network"}'` |
| `refresh_view` | 让当前分组所有面板立刻重取一次 | `acdev action linuxdash refresh_view '{}'` |

前三个是 `readOnly`，`switch_view` 只改界面，`refresh_view` 不改变任何系统状态。

### 3. 原项目没有的新功能（4 个，页面底部）

上游 linux-dash 没有这四块，数据来自新增的 `src/collectors/live.ts` 与 `/api/live`：

- **Health Checks**：内存使用率、每核 1 分钟负载、最满的挂载点、swap 使用率，
  按 `85% / 95%`（负载 `1×/2×` 每核）给出 ok / warn / critical 结论；
- **Listening Ports**：解析 `/proc/net/tcp{,6}` 的 LISTEN 状态，再用 `/proc/<pid>/fd`
  的 socket inode 反查进程名，等价于 `ss -ltnp`；
- **Disk Throughput**：`/proc/diskstats` 两次采样求差，只取 `/sys/block` 下的整盘
  （跳过 `ram*`/`loop*`/`dm-*`/`pmem*`），按盘给读/写 KB/s；
- **Trend**：在页面里留最近 5 分钟的 CPU 与内存曲线（75 个点 × 4 秒），
  关掉标签页就丢，不落盘、不改系统。

四张卡片共用一次 `GET /api/live`（该响应同时带回 `sample: {cpu, mem}`），
4 秒一轮，页面切到后台时暂停轮询。

## 开发与构建

每一项的实测结果、命令与输出都记在 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。

```sh
acdev dev        # 打开窗口，改代码自动重建（需要 Bun 1.4+ 在 PATH 上）
acdev check      # 配置与入口检查
acdev build      # 产物在 .acde/：web/（页面）+ backend/server.js
bun tools/probe.ts memory_info cpu_info   # 不需要窗口，直接打印每个模块的采集结果
acdev action linuxdash read_health '{}'   # 像总管 AI 一样调用声明的 action
```

> `actions` 与 `acde:actions` 需要 acdev 1.2.3 及以上（SDK 已随仓库提交在 `.acde-sdk/`）；
> 本地用 1.2.3 构建与验证，CI 用仓库里 pin 的版本跑 `check` + `build`，两边都通过。

## 用了哪些 AI 工具

- 豆包（Doubao）办公模式 Agent：按 `MIGRATION-BRIEF.md` 完成结构改造、`server.ts` 与
  全部 `/proc` 采集器、前端垫片与无障碍补丁、README；并在 Linux 云主机上用
  `tools/probe.ts` 对照 `free -m` / `df -h` / `top` 校验采集结果。
- 同一 Agent 在 Linux 云主机上用 Bun + headless 浏览器复核了五个分组的真实数据、
  自动刷新与零控制台报错，并用平台适配层 `acde-listen.js` 验证了私有 unix socket 上
  的 HTTP 与 WebSocket。

