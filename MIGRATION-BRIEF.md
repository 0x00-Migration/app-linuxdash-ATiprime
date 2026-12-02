# linux-dash → Dopame OS 迁移说明（交给执行 AI 的工作说明）

> 你是执行这次迁移的 AI。读完这份文档就直接动手，不要再来问背景。
> 目标：把 linux-dash 完整迁移成一个 Dopame OS 应用，通过 Star Hunter 比赛的验收。

---

## 0. 一句话任务

把开源项目 **linux-dash v2.0.0**（MIT，GitHub `tariqbuilds/linux-dash`，约 1 万星）
打包进 `acdev` 工程，做成一个在干净 Dopame OS 上装上就能用、核心功能全部可用的应用。

---

## 1. 现场信息（照这个来，别猜）

| 项 | 值 |
|---|---|
| 工程目录 | `D:\ITEMs\AI作品\李大海C-Linux\app-linuxdash-ATiprime` |
| Git 远端 | `https://github.com/0x00-Migration/app-linuxdash-ATiprime.git`（只能推这个仓库） |
| 系统 | Windows（PowerShell 5.1），Node v24.19.0，Bun 1.4.5（winget 装），git 2.56.1 |
| acdev | **1.2.3 已装好**：`%USERPROFILE%\.acdev\current\bin\acdev.cmd`，运行时 1.2.3，`acdev doctor` 通过 |
| SDK | 已执行 `acdev sdk update`，`@acde/api` 为 1.2.3（`file:./.acde-sdk`，已加入 `.gitignore`） |
| 已验证 | `acdev check` 通过、`acdev build` 能产出 `.acde/` |
| 比赛 | Star Hunter，2026-12-10 23:59:59（北京时间）截止；只认截止时 `main` 分支那一版 |
| 提交方式 | 推到远端 main 就算提交，没有别的提交入口 |
| 开发机 | **不需要** Dopame OS；验收由主办方在干净环境做 |

工程现在只是 `acdev new` 的空模板（`id: my-app`，一个 Hello 页面）。所有东西都要改。

---

## 2. 比赛怎么判（决定你写什么）

### 2.1 三条硬指标，缺一不可

1. **完整打包**：前端、后端、用到的程序全在应用包里。只套远程网页的壳不算。
2. **独立运行**：在刚装好的干净 Dopame OS 上只装这一个应用就能跑。
3. **功能完整**：下面三条核心功能逐条可用，**只做到一部分算不通过**。

### 2.2 必须通过的 3 条核心功能（验收就查这些）

- [ ] 打开应用，显示 **CPU、内存、磁盘、进程**
- [ ] 数值**定时刷新**（不用手动刷页面）
- [ ] 能**切换系统 / 网络 / 应用等分组**，切换后对应面板正常

项目难度 10 分（C 档）。通过验收 = 完成奖 100 元 + 10 项目分。

### 2.3 可选加分（先做完主线，有余力再做）

| 加分 | 要求 | 分 |
|---|---|---|
| 总管能操作 | 面板上每个按钮/输入框/列表/对话框都有可读名字（文字、`aria-label`、关联 `label`），用原生元素或正确 `role`，不用 div 模拟按钮。总管 AI 拿着核心功能清单能自己点完 | +10 |
| 总管能调用 | 声明一组可调用功能（名字、用途、参数），至少覆盖 3 条核心功能，写法见主办方"选手指南"随 `acdev` 发布版 | +15 |
| 新功能 | 原项目没有、你加的功能，README 写清用途和验证方法；只改样式不算 | 每个 +5，上限 +20 |

---

## 3. 目标物分析（linux-dash 到底怎么跑的）

上游仓库 `tariqbuilds/linux-dash`，版本 2.0.0，MIT。

```
app/
├── index.html              AngularJS 1.x 页面（ng-view 路由）
├── linuxDash.min.js        ~226KB，已压缩的前端（含 WebSocket 客户端）
├── linuxDash.min.css
└── server/
    ├── index.js            Express 后端（main）
    ├── linux_json_api.sh   bash 脚本，每个 module 一个函数，输出 JSON 片段
    ├── index.go / index.py / index.php   其它语言实现（不用管）
    └── config/ping_hosts
bin/linux-dash              命令行入口
```

### 3.1 后端行为（`app/server/index.js`）

- `express.static(app/)`，`GET /` 返回 `app/index.html`
- `GET /server/?module=<name>` → `spawn(linux_json_api.sh, [name])`，把脚本 stdout 原样返回
- `GET /websocket` → `{ websocket_support: true }`
- 同一个 http server 上挂 `websocket` 包，**接受任意路径的升级请求**；客户端发来 `moduleName`，后端跑脚本回 `{ "moduleName": ..., "output": "..." }`
- 默认 `listen(80, '0.0.0.0')`

### 3.2 前端行为（`linuxDash.min.js`，关键片段）

```js
var websocketUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://')
                 + window.location.hostname + ':' + window.location.port;
websocket.connection = new WebSocket(websocketUrl);
// 连不上时回落到：
var moduleAddress = 'server/?module=' + moduleName;   // 相对路径
$http.get(moduleAddress)
```

**这两处就是迁移的全部难点**：WebSocket 的地址是"当前 host + 当前 port"，API 是相对路径 `server/?module=`。

### 3.3 已知的坑

1. `linux_json_api.sh` 依赖 `bash` 和 `lscpu / ps / df / free / arp / sensors / whereis ...`。**干净环境里这些命令大概率不全**，脚本会返回非法 JSON，前端会崩。
2. `app/index.html` 引用了 `fonts.googleapis.com` 和 `html5shim.googlecode.com` 两个外网资源，离线环境会卡住。必须删掉或本地化。
3. 后端默认监听 80 且绑 `0.0.0.0`，在 Dopame 上要改成"随平台改写"的写法（见 4.2）。
4. 前端是压缩过的，尽量别改 `linuxDash.min.js`；要改就改 `index.html` 加垫片。

---

## 4. 目标架构（按这个做）

### 4.1 目录结构

```
app-linuxdash-ATiprime/
├── acde.config.jsonc          # id/entry/backend 都改掉
├── package.json               # name 改 linuxdash
├── server.ts                  # 新的后端：静态文件 + /server/ API + WebSocket
├── src/collectors/*.ts        # 用 JS 读 /proc 采集数据（替代 bash 脚本）
├── public/                    # 原样放进来的前端资源
│   ├── index.html             # 改过的（删 CDN、加 WebSocket 垫片、加 aria）
│   ├── linuxDash.min.js       # 原样
│   └── linuxDash.min.css      # 原样
├── vendor/linux-dash/         # 上游快照（含 LICENSE.md 和 linux_json_api.sh，作参考/兜底）
└── README.md                  # 比赛要求的说明
```

`vendor/` 里保留上游 `LICENSE.md` 和 `linux_json_api.sh`：一是守 MIT 许可证和署名，二是当兜底（环境里有 bash 就用脚本，没有就用 JS 采集器）。

### 4.2 后端必须遵守的平台规则

- 后端入口是 `server.ts`，由 acdev 打成一个 JS 文件，**在 Dopame OS 上用 Bun 跑**。
- **不许对外开 TCP 端口**。正常写 `createServer(...).listen(3000)` 即可，运行时会自动把 `listen(3000)` 改写成应用私有 unix socket。所以：
  - 端口写死在 `3000`，并在 `acde.config.jsonc` 里写 `"backend": { "port": 3000 }`。
  - 页面里用 `http://localhost:3000/...` 或同源相对路径访问它，都能通。
- 页面来源是 `http://acde.local`，没有地址栏；外部链接要用应用内的入口打开（本项目用不到）。
- `confirm()` 恒为 `false`、`prompt()` 恒为 `null`（本项目用不到，但别引入）。
- 没有 Service Worker / WebRTC / MediaSource；`crypto.subtle` 只有 `digest`（本项目用不到）。
- 只带 Linux 预编译的原生模块；能不用原生模块就不用（本项目不需要）。
- 文件一律写应用数据目录，不写安装目录（本项目只读 /proc，不写文件）。

### 4.3 `acde.config.jsonc` 目标内容

```jsonc
{
  "$schema": "./acde.config.schema.json",
  "type": "app",
  "id": "linuxdash",
  "label": "linux-dash",
  "icon": "dash",
  "entry": "/",
  "size": [1100, 760],
  "capabilities": {},
  "optional": [],
  "services": [],
  "requests": [],
  "schemes": [],
  "backend": { "entry": "server.ts", "port": 3000 }
}
```

`entry: "/"` 的意思是：窗口打开后端返回的 `/`，之后页面、资源、接口全部由后端提供。

### 4.4 前端 `index.html` 要改的三处

1. **删掉两个外网资源**：Google Fonts 的 `<link>` 和 html5shim 的 `<script>`。
2. **加 WebSocket 垫片**，放在 `linuxDash.min.js` 之前：

```html
<script>
(function () {
  var Real = window.WebSocket;
  function Shim(url, protocols) {
    var u;
    try { u = new URL(url, location.href); } catch (e) { u = null; }
    // 页面来自 http://acde.local，前端会拼出 ws://acde.local（没有端口），
    // 打到的是静态服务而不是应用后端。统一改到后端约定的 3000 端口。
    if (u && u.hostname === location.hostname && !u.port) {
      u = new URL('ws://localhost:3000/');
    }
    return protocols === undefined ? new Real(u.href) : new Real(u.href, protocols);
  }
  Shim.prototype = Real.prototype;
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { Shim[k] = Real[k]; });
  window.WebSocket = Shim;
})();
</script>
```

> 用 `new` 调用构造函数时返回对象是合法的，`instanceof` 和事件都正常。

3. **补可读名字**（为 +10 加分）：导航链接、模块卡片标题加 `aria-label` 或可见文字；图表容器加 `role="img"` + `aria-label="CPU 使用率"` 之类。不要用 div 假装按钮。

### 4.5 后端 `server.ts` 要实现的接口

| 方法/路径 | 行为 |
|---|---|
| `GET /` | 返回 `public/index.html` |
| `GET /linuxDash.min.js`、`/linuxDash.min.css`、其它静态文件 | `public/` 里的文件平台会在应用根路径自动提供，一般不用后端管；但后端也实现一份兜底，带正确 `Content-Type` |
| `GET /server/?module=<name>` | 返回该模块的 JSON 数据（保持上游格式：注意上游是**拼接后的 JSON 文本**，前端直接 `JSON.parse` 使用） |
| `GET /websocket` | 返回 `{ "websocket_support": true }` |
| `WS /` | 收客户端发来的 `moduleName`，回 `{ moduleName, output }`，`output` 是 JSON 字符串（和上游一致） |

静态文件路径解析要同时兼容开发和构建：

```ts
const candidates = [
  new URL('../web/', import.meta.url),      // 构建后 .acde/backend -> .acde/web
  new URL('../public/', import.meta.url),   // 开发时
  new URL('../public/', new URL('./', import.meta.url)),
];
```

> 构建产物的布局是 `.acde/{package.json, web/, backend/}`。`public/` 会被原样复制到 `.acde/web/`，所以后端按 `../web/` 找就对了。**一律按 `import.meta.dir` 的相对路径找文件，不要用 `process.cwd()`**（运行时的工作目录是应用数据目录）。

要让后端带上非 `public/` 的文件（比如兜底用的 `linux_json_api.sh`），用 `backend.files`，路径相对工程根，构建时按原位置拷进 `backend/`：

```jsonc
"backend": {
  "entry": "server.ts",
  "port": 3000,
  "files": ["vendor/linux-dash/app/server/linux_json_api.sh"]
}
```

### 4.6 数据采集：用 JS 读 /proc，不要依赖 bash 工具

模块名沿用上游（前端写死了这些名字，**不要改名**）。每个采集器都必须返回**合法 JSON**，取不到数据就返回空数组/空对象并带 `"error"` 字段，绝不能让前端 `JSON.parse` 失败。

| module | 数据源 | 备注 |
|---|---|---|
| `cpu_info` | `/proc/cpuinfo` | 型号、核数、主频 |
| `cpu_intensive_processes` | `/proc/*/stat` + `/proc/*/cmdline`（或 `ps` 存在时 spawn） | pid、user、cpu%、rss、cmd，按 CPU 降序取 15 |
| `cpu_temp` | `/sys/class/thermal/thermal_zone*/temp` | 没有就返回 `{"error":"unsupported"}` |
| `memory` | `/proc/meminfo` | total/used/free/available/swap |
| `disk_partitions` / `disk_usage` | `/proc/mounts` + `fs.statfs()` | 读不到就返回 `[]` |
| `network` / `bandwidth` | `/proc/net/dev` | 接口、rx、tx |
| `uptime` | `/proc/uptime` | 秒 |
| `loadavg` | `/proc/loadavg` | 1/5/15 |
| `users` / `arp_cache` / `common_applications` | 有命令就 spawn，没有返回空 | 非核心 |
| 其它未知 module | 先试 `bash vendor/linux-dash/app/server/linux_json_api.sh <module>`，失败返回 `{}` | 兜底 |

CPU 使用率：两次读 `/proc/stat` 间隔 500ms 算差值。

**先确认模块名清单**：在 `linuxDash.min.js` 里搜 `moduleName`、`href="#/"`、`/server/?module=` 附近的字符串，把真实名字抄出来，不要凭记忆写。

### 4.7 实时刷新怎么做

前端自己会维持 WebSocket 连接并以固定间隔重发 moduleName（上游行为）。后端只需要：
- 每个 WS 连接维护一个定时器，按前端请求的 module 每 1s 推一次；
- 或者收到消息就回一次，前端会自己再发。

**先跑起来看网络面板**：`acdev dev` 打开窗口，看 WS 是否连上（地址应是 `ws://localhost:3000/`），看请求是重复发还是发一次。以实际行为为准，不要凭空猜。

---

## 5. 执行步骤

### 第 0 步：环境自检（5 分钟）

```powershell
acdev doctor                 # acdev 和运行时都就绪
acdev skills install         # 给编码 agent 装上 acdev 用法（可选，但推荐）
bun --version                # 需要 >= 1.4
acdev check                  # 现在应该是模板的空应用
```

`package.json` 里 `packageManager` 是 `bun@1.4.5`，**没装 Bun 的话 `acdev dev` 会失败**。两条路：

- 装 Bun（首选）：`powershell -c "irm bun.sh/install.ps1 | iex"`
- 如果 bun.sh 连不上：把 `package.json` 的 `"packageManager": "bun@1.4.5"` 改成 `"npm@10"`（或直接删掉这一行），acdev 会改用本机 Node v24。本项目没有构建步骤，用 Node 开发完全够；构建产物在 Dopame OS 上仍然由 Bun 跑。

### 第 1 步：拉上游源码进 `vendor/`

```powershell
git clone --depth 1 https://github.com/tariqbuilds/linux-dash.git vendor/linux-dash-src
```

（网络不通就换 `git clone --depth 1 https://github.com/afaqurk/linux-dash.git`，或让用户代下 zip。）
把 `app/index.html`、`app/linuxDash.min.js`、`app/linuxDash.min.css` 复制到 `public/`，
把 `app/server/linux_json_api.sh`、`LICENSE.md` 放进 `vendor/linux-dash/`。
删掉 `vendor/linux-dash-src` 里多余的东西（`node_modules`、`.git`）。

### 第 2 步：10 分钟路由验证（关键，别跳过）

先写一个最小 `server.ts`（只做：`GET /` 返回一段 HTML、`GET /api/ping` 返回 JSON、WS 回显），
配置 `entry: "/"`、`backend.port: 3000`，然后：

```powershell
acdev dev
```

在打开的窗口里用 devtools 验证四件事：
1. `GET /` 能出页面（说明 entry "/" 生效）
2. `fetch('/api/ping')` 返回 200（同源到后端）
3. `new WebSocket('ws://localhost:3000/')` 能连上并收到回显
4. `fetch('/server/?module=uptime')` 也到后端（相对子路径不被静态服务截走）

四项都通过再往下写；有一项不通过，就在这一步解决（改 entry、改端口、改路径），不要带着问题往下堆代码。

### 第 3 步：接前端

1. `public/index.html` 按 4.4 改三处
2. `server.ts` 按 4.5 实现静态服务和 `/server/`
3. `acdev dev` 打开，页面应该能显示骨架；此时数据可能是空的，正常

### 第 4 步：实现采集器

按 4.6 逐个写，每写一个就在页面里切到对应模块看数字对不对。
**优先级：内存 → CPU → 磁盘 → 进程 → 网络 → 其它**（核心功能只查前四个）。

判断"对"的标准：数字和 `top`/`free -m`/`df -h` 差不太多，且 1 秒后自己会变。

### 第 5 步：打通实时刷新

按 4.7 做，确认 WS 连接成功、数字自动跳。如果 WS 实在打不通，**兜底方案**：在 `index.html` 里加一个 `setInterval` 调 `server/?module=` 重新渲染——但先试 WS，因为前端本来就按 WS 写的。

### 第 6 步：验收自测（按主办方的清单逐条过）

**用命令看结果，别只靠肉眼看窗口**（acdev 自带一套调试命令，`acdev dev` 跑着时在另一个终端执行）：

```powershell
acdev dev --headless          # 后台跑，不开窗口，改代码自动重建
acdev webs                    # 应用页面起来了没
acdev inspect                 # 把页面当成文字看：每个可见元素 + ref
acdev shot linuxdash -o shot.png   # 截图，直接看图
acdev console --level errors  # JS 报错（构建失败也会在这里显示 BUILD error）
acdev network --failed        # 失败的请求（API/WS 有没有 404）
acdev eval linuxdash 'document.title'
acdev stop                    # 结束 dev
```

逐条过：

- [ ] `acdev inspect` 里能看到 CPU、内存、磁盘、进程四块，数值不是 `NaN`/空
- [ ] 隔 2 秒再 `acdev shot`，数字变了（自动刷新）
- [ ] 点分组（系统/网络/应用）能切，切完面板正常渲染
- [ ] `acdev console --level errors` 干净，`acdev network --failed` 没有 `/server/` 或 WS 失败
- [ ] 断网状态下页面不白屏
- [ ] `acdev check` 0 error
- [ ] `acdev build` 成功，`.acde/` 里有 `web/` 和 `backend/server.js`
- [ ] 把 `.acde/` 拷到别处，用 `acdev dev --desktop dopame` 或安装后启动，仍然能用

### 第 7 步：写 README（必须，验收会看）

模板（主办方要求）：

```markdown
# linux-dash for Dopame OS

## 原项目
- 上游：https://github.com/tariqbuilds/linux-dash
- 版本：v2.0.0（迁移基准 commit: <填 sha>）
- 许可证：MIT（见 vendor/linux-dash/LICENSE.md）

## 改了什么、为什么
1. 后端从 Express 换成单文件 server.ts（平台要求单入口、不开 TCP 端口）
2. 数据采集从 bash 脚本改为直接读 /proc（干净环境没有 lscpu/ps 等命令），保留脚本作兜底
3. 前端只改 index.html：删掉两个外网 CDN 资源、加 WebSocket 地址垫片、补无障碍名字
4. WebSocket 从"当前 host:port"改为固定的 ws://localhost:3000（平台把该端口改写到应用私有 socket）

## 随包带的 / 现场安装的服务
- 无外部服务、无数据库；只读 /proc，不写文件
- 无原生模块

## 核心功能验证步骤
1. 打开应用 → 首页显示 CPU、内存、磁盘、进程
2. 等待 2 秒 → 数值自动变化
3. 点击导航切换 系统/网络/应用 → 对应面板正常显示

## 用了哪些 AI 工具
- <如实写：例如 Claude Code / Cursor / ChatGPT，做了哪些部分>
```

### 第 8 步：提交

```powershell
git add -A
git commit -m "feat: migrate linux-dash to Dopame OS"
git push origin main
```

推送即提交。截止 12/10 23:59:59 前把最终版推到 `main`，之后仓库变只读。

---

## 6. 硬性禁止 / 易错点

- ❌ 不要把页面做成 iframe 套远程地址（"只套壳不算迁移"）
- ❌ 不要依赖外网 CDN（验收环境虽有网，但外网资源不稳，且首屏会卡）
- ❌ 不要把数据写到安装目录
- ❌ 不要新增数据库、Redis、Docker 之类的东西
- ❌ 不要用 `better-sqlite3` 这类 Bun 加载不了的 V8 原生扩展（本项目用不到）
- ❌ 不要在 `linuxDash.min.js` 里做大改（改 `index.html` 加垫片更稳）
- ⚠️ 端口一律写 `3000` 并同步到 `acde.config.jsonc`
- ⚠️ 所有 API 返回必须是合法 JSON，单个模块失败不能拖垮整页
- ⚠️ 保留 MIT 许可证和上游署名
- ⚠️ 提交前 `git status` 确认没有把 `node_modules`、`.acde/`、临时文件提交上去（`.gitignore` 已含 `.acde`）

---

## 7. 完成定义（DoD）

1. `acdev check` 无 error，`acdev build` 成功
2. `acdev dev` 打开后，四条核心功能全部可用（CPU/内存/磁盘/进程 + 自动刷新 + 分组切换）
3. `public/index.html` 不含任何 `http(s)://` 外链资源
4. README 按模板写全
5. 代码已推到 `main`

做完这些，这次迁移的最低目标（10 分 + 100 元完成奖）就拿到了。
有余力再按第 2.3 节做加分项，**不要为了加分影响主线**。
