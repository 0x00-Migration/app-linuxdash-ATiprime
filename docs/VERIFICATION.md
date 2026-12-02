# 验证记录

本文件记录这个迁移包在真实环境里跑出来的结果，命令都可以照抄复现。截图在
`docs/screenshot.png`（Linux 真实数据）。

## 环境

| 用途 | 机器 | 版本 |
| --- | --- | --- |
| 打包与运行时 | Windows 11（本地开发机） | acdev 1.2.3（contract level 1）、Bun 1.4.5、Node 24.19.0 |
| 真实内核数据 | Ubuntu 22.04.5，kernel 6.6.95 | Bun 1.3.3、Chrome 146 |
| CI | GitHub Actions ubuntu-latest | 仓库里 pin 的 acdev 版本 |

## 1. 打包

```sh
acdev check    # ok: linuxdash, app (acde.config.jsonc)
               # ok: windows (desktop, standalone): every required capability is there
acdev build    # acdev: built app linuxdash into .acde
```

产物：`.acde/web/`（index.html、extras.js/css、上游 linuxDash.min.js/css、vendor/linux-dash）、
`.acde/backend/server.js`、`.acde/package.json`。`package.json` 里带 `actions` 声明，
说明打包没有把加分项丢掉。

CI：`Check and build` 在 `5c07bd6`（run 46922136434）与 `d5f2560`（run 46924768531）上均为 success。

## 2. 干净运行时里能跑（不是本机 dev server）

```sh
acdev dev --headless
acdev webs      # linuxdash#1  app  linuxdash  Linux Dash : Simple, beautiful server monitoring web dashboard
acdev inspect   # 窗口 -> navigation "Dashboard sections" -> 每个面板是 region "..."
acdev console --level errors --since reload   # acdev: no console entries
```

`acdev inspect` 关键片段（总管 AI 能看见、能点的东西）：

```
- window "Linux Dash : ..." [app=linuxdash] [focused] [fullscreen]
  - navigation "Dashboard sections"
    - link "system status" [current]
    - link "network"
  - region "RAM Usage"
    - button "Collapse or expand RAM Usage" [expanded]
    - button "Refresh RAM Usage now"
  - region "Disk Partitions"
    - table "Disk Partitions"
      - columnheader "Name" / "Stats" / "Used" / "Mount"
```

## 3. 声明的 5 个 action 全部可调用

```
echo '{"module":"cpu_info"}'  | acdev action linuxdash read_metric -          -> "ok": true
echo '{}'                     | acdev action linuxdash read_health -           -> "ok": true
echo '{}'                     | acdev action linuxdash list_listening_ports -  -> "ok": true
echo '{"view":"network"}'     | acdev action linuxdash switch_view -           -> "ok": true
echo '{}'                     | acdev action linuxdash refresh_view -          -> "ok": true
```

`switch_view` 之后 `acdev inspect` 里 `link "network"` 变为 `[current]`，
说明 action 真的动了界面，不只是返回 true。

## 4. 真实 `/proc` 数据（Ubuntu 22.04，`bun server.ts` 直接起）

```sh
curl -s 127.0.0.1:3000/api/ping        # {"ok":true,...}
curl -s 127.0.0.1:3000/api/module/current_ram   # {"total":8129,"used":...,"available":...}
curl -s 127.0.0.1:3000/api/live
```

`/api/live` 实测输出（节选）：

```json
{"alerts":{"level":"ok","checked":3,"items":[
   {"label":"Memory","value":"10 %","detail":"807M of 7.9G used"},
   {"label":"Load (1 min)","value":"0.16","detail":"0.63 over 4 cores"},
   {"label":"Disk","value":"5 %","detail":"/opt/tiger/bytefaas/binary is the fullest mount"}]},
 "ports":[{"port":3000,"address":"::","process":"bun","pid":"1153"},
          {"port":9222,"address":"127.0.0.1","process":"chrome","pid":"842"},
          {"port":8091,"address":"127.0.0.1","process":"python-server","pid":"810"}, ...20 条],
 "io":[{"device":"vda","read":"0 KB/s","write":"3731 KB/s"}],
 "sample":{"cpu":14,"mem":10}}
```

页面侧（Chrome 无头渲染，`docs/screenshot.png`）：9 个上游面板全部出数，底部四张卡片
Health Checks / Listening Ports / Disk Throughput / Trend 都有真实值，控制台零报错。

## 5. 平台的私有 socket 路径

用 acdev 0.1.3 的 `acde-listen.js` 预加载跑同一条服务端代码：日志出现
`acdev: port 3000 is served through acde, not over TCP`，生成 `srwxr-xr-x 3000.sock`；
`curl --unix-socket` 拿到 200，手工 WebSocket 握手拿到 `HTTP/1.1 101 Switching Protocols`
并收到 `{"moduleName":"current_ram","output":"..."}`。也就是说 Bun 分支
（`Bun.serve` + `websocket`）在 unix socket 上 HTTP 与 WS 都通。

## 6. 已知限制

- 页面上的 Windows/macOS 场景没有 `/proc`，那几个面板只能空着；验收环境是 Linux。
- `actions` 需要 acdev ≥ 1.2.3；仓库 CI 仍 pin 在 0.1.3（workflow 文件不在本次改动范围内），
  但配置按 1.2.3 的 schema 校验，CI 的 `check` + `build` 同样通过。
