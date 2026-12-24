# SniffKit — 桌面抓包分析工具（MVP）

基于 **Electron + Vue 3 + whistle + WinDivert** 自研的 Windows 抓包分析工具。
聚焦四件事：**抓包分析**、**流量转发**、**图片 / 视频 / 电子书 资源嗅探**，不含账号、会员、插件市场、投屏等庞杂功能。

![截图](docs/screenshot.png)

---

## 一、功能清单（MVP）

| 模块 | 说明 |
|---|---|
| 抓包分析 | 内置 whistle 内核（仅监听 `127.0.0.1:8899`），HTTP / HTTPS（HTTP/2）请求列表、状态码、耗时、大小、请求头 / 响应头、请求体 / 响应体预览（文本 / JSON 自动格式化 / 图片预览），支持搜索、清空、复制链接、复制 cURL、浏览器打开 |
| 代理抓包 | 一键把 Windows 系统代理切到 `127.0.0.1:8899`（备份并在停止 / 退出时自动恢复原设置），适合浏览器与遵循系统代理的应用 |
| 全局抓包 | 通过 WinDivert 驱动在网络层捕获本机全部 80 / 443 出站 TCP 流量并透明重定向到 whistle，不依赖应用是否遵循系统代理（**需要管理员权限**） |
| 流量转发 | 把抓到的流量同时转发到上游代理（如 Fiddler / Charles / 另一个 whistle），填入 `host:port` 一键开启 / 关闭 |
| 图片嗅探 | 按扩展名 / MIME / 文件魔数识别 `jpg png gif webp bmp svg ico avif heic...`，列表内显示缩略图，详情可看大图 |
| 视频嗅探 | 识别 `mp4 m3u8 flv ts mkv webm mov mpd ...`；`m3u8 / mpd` 标记为 **直播流 / 流媒体**，并可预览 m3u8 文本内容 |
| 电子书嗅探 | 识别 `pdf epub mobi azw / azw3 chm djvu fb2 cbz / cbr lit ...`（无扩展名时可凭 `%PDF` 等魔数兜底） |
| 证书管理 | 一键安装根证书到当前用户「受信任的根证书颁发机构」（`certutil -user`，需在系统弹窗点“是”）、卸载、导出 `.crt` |
| 系统托盘 | 点击窗口关闭按钮时隐藏到任务栏通知区域（角标），抓包 / 转发继续后台运行；左键单击托盘图标恢复窗口，右键菜单可显示主窗口或退出 SniffKit；首次隐藏会冒泡提示 |
| 其他 | 分类计数标签（全部 / 图片 / 视频 / 电子书 / JSON / 其他）、关键字过滤、复制当前筛选结果全部链接、一键清空 |

---

## 二、快速开始

> 环境：Windows 10/11 x64，Node.js ≥ 20（开发时使用 Node 22）。

```powershell
cd sniffkit
npm install          # 首次安装（Electron 下载可设置 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/）
npm run build        # 构建 Vue 界面到 dist/
npm start            # 启动应用
```

也可以直接双击：

- `启动SniffKit.bat` —— 普通方式启动（代理抓包 / 流量转发 / 资源嗅探）
- `以管理员身份启动.bat` —— 提权启动（全局抓包必需）

启动后抓包内核（whistle）自动在 `127.0.0.1:8899` 就绪（若 8899 被占用会自动换一个空闲端口，界面右上角有显示）。

---

## 三、使用说明

### 1）代理抓包（推荐先用这个）

1. 点击 **安装根证书**，在 Windows「安全警告」弹窗中点击“是”（不装证书只能抓到 HTTP 明文，HTTPS 会报证书错误）；
2. 点击 **开始代理抓包**，系统代理会切到 `127.0.0.1:8899`；
3. 正常浏览网页 / 使用客户端，左侧实时出现请求；点行右侧 **复制 / 打开**，或点行看右侧详情（概览 / 请求头 / 响应头 / 响应内容）；
4. 左侧分类栏切换 **全部 / 图片 / 视频 / 电子书 / JSON / 其他**，按类型查看嗅探结果，行内缩略图、类型标签（`PNG`、`M3U8 直播流`、`PDF`…）、大小一目了然；图片行鼠标悬浮可看放大缩略图；
5. 再次点击 **停止代理抓包**（或直接关闭应用）会自动恢复原系统代理设置。

### 2）全局抓包（WinDivert，管理员）

1. 用 `以管理员身份启动.bat` 启动（或界面提示时点「以管理员身份重启」）；
2. 点击 **开始全局抓包**：本机所有进程发往 80 / 443 的 TCP 流量都会被透明重定向到 SniffKit，并在列表里展示（HTTPS 同样需要先安装根证书）；
3. 工具栏会实时显示「已捕获 / 重定向 / 还原」计数；再次点击停止即恢复。

> 说明：全局模式当前只处理 IPv4 的 80 / 443 端口；本应用自身（Electron / whistle）的连接会通过 `GetExtendedTcpTable` 查询所属 PID 自动放行，避免回环。

### 3）流量转发（上游代理）

1. 先打开另一个抓包工具（Fiddler `127.0.0.1:8888`、Charles `127.0.0.1:8888` 等）并记下其代理地址；
2. 在「流量转发」输入框填入 `host:port`，点 **开启转发**；
3. 此后 SniffKit 抓到的请求会同时转发给上游工具继续处理（规则：`* proxy://host:port`），SniffKit 自身列表照常记录；点 **关闭转发** 清除规则。

### 4）资源嗅探

左侧分类栏按类型筛选，嗅探结果会随抓包实时更新：

- **图片**：行内缩略图 + `PNG / JPG / WEBP / GIF / SVG…` 标签；鼠标悬浮在图片行上会弹出放大缩略图，点开详情 →「响应内容」看大图；「复制链接」可直接拿去下载；
- **视频**：`MP4 / FLV / WEBM…` 以及 **`M3U8 直播流` / `MPD 流`**（高亮标签），m3u8 可在「响应内容」里直接看到分片清单；
- **电子书**：`PDF / EPUB / MOBI / AZW3 / CHM / DJVU / FB2 / CBZ…`；
- **JSON**：`application/json`、`application/xxx+json` 或 `.json` 接口单独归到 JSON 分类，详情里自动格式化预览；
- 列表右上角 **复制链接** 可把当前筛选结果的全部 URL 一次性复制到剪贴板。

---

## 四、目录结构

```
sniffkit/
├─ electron/                  主进程（CommonJS）
│  ├─ main.js                 窗口、IPC、状态管理、whistle 数据轮询
│  ├─ preload.js              contextBridge 暴露 window.sniffkit API
│  ├─ whistle-core.js         编程式启动 whistle、取数、默认规则（流量转发）
│  ├─ system-proxy.js         Windows 系统代理读写（reg.exe + WinINet 刷新）
│  ├─ cert.js                 根证书查询 / 安装 / 卸载 / 导出（certutil -user）
│  ├─ global-capture.js       WinDivert 全局抓包（koffi 调 DLL，重定向 + 回程还原）
│  ├─ sniff.js                资源分类（扩展名 / MIME / 魔数）与记录构建
│  └─ smoke.js                端到端冒烟测试（SNIFFKIT_SMOKE=1 时启用）
├─ src/                       渲染层（Vue 3 + Vite）
│  ├─ App.vue                 单页界面：工具栏 / 分类列表 / 详情面板
│  ├─ style.css               浅色主题样式（对齐 ChalkLee 设计语言）
│  └─ main.js / index.html
├─ bin/                       WinDivert.dll / WinDivert64.sys（来自开源 WinDivert 2.2）
├─ scripts/                   自测脚本（test-core / test-global-logic / test-sysproxy / run-smoke）
├─ docs/screenshot.png        界面截图
├─ .github/workflows/build.yml  GitHub Actions：自动构建 Windows 安装包
└─ dist/                      Vue 构建产物（npm run build 生成）
```

运行时数据：`%APPDATA%\sniffkit\sniffkit-data`（whistle 规则、证书 `whistle\.whistle\certs\root.crt`、系统代理备份 `sysproxy-backup.json`）。

---

## 五、工作原理简述

```
浏览器/应用 ──(系统代理 或 WinDivert 透明重定向)──▶ whistle(127.0.0.1:8899)
                                                    │  HTTPS MITM（自签根证书）
                                                    ▼
                                              目标服务器
        whistle 会话数据 ──轮询 getData/getItem──▶ 主进程 sniff.js 分类 ──IPC──▶ Vue 界面
        whistle 默认规则 * proxy://host:port ──▶ 上游抓包工具（流量转发）
```

- **whistle**（MIT）：HTTP/HTTPS/HTTP2/WebSocket 代理、证书签发、会话记录，直接以 npm 依赖嵌入主进程；
- **WinDivert**（LGPLv3）：网络层抓包与改包，`koffi` FFI 直接调用 `WinDivert.dll`（无需编译原生模块）；
- **流量转发**：通过 whistle 的规则引擎 `* proxy://host:port` 指定上游代理；
- **嗅探**：`sniff.js` 综合 `Content-Type`、URL 扩展名、响应体文件头魔数分类，不依赖第三方库。

---

## 六、测试

```powershell
npm test         # 核心逻辑单测：whistle 抓包/分类/上游转发 + WinDivert 重定向包改写逻辑
npm run smoke    # 启动真实 Electron 窗口做端到端冒烟（含界面、按钮、系统代理开关与恢复、截图）
```

- `scripts/test-core.js`：本地起测试站点，经 whistle 发起 html / json / png / m3u8 / mp4 / pdf / epub 请求，断言分类、缩略图、文本预览、POST 请求体，并起第二个 whistle 实例验证「流量转发」上游收到请求；
- `scripts/test-global-logic.js`：构造 IPv4/TCP 包模拟 WinDivert 收发，验证 SYN/数据包目的地址改写、回程包源地址还原、本进程连接放行、IPv6 放行、旧连接放行等；
- `scripts/test-sysproxy.js`：验证系统代理开启后目标指向 `127.0.0.1:<port>`，关闭后完整恢复原值；
- `scripts/run-smoke.js`：驱动真实窗口，校验渲染层行数、分类筛选、图片详情预览、工具栏按钮、状态条等，并产出 `scripts/smoke.png`。

---

## 七、已知限制（MVP 范围）

1. **全局抓包需管理员权限**：WinDivert 驱动加载需要管理员令牌；非管理员时界面会给出提示与「以管理员身份重启」按钮；
2. 全局模式目前只处理 **IPv4 + TCP 80/443**，IPv6 与其它端口不拦截；Whistle 侧对无 SNI / 无 Host 的直连 IP 请求只能按 `127.0.0.1` 处理；
3. HTTPS 解密依赖根证书，安卓 / iOS 等移动设备证书安装页、系统级证书安装暂未做；
4. 未包含资源下载器（m3u8 合并、ffmpeg 转码）与投屏 —— 当前提供复制链接 / 浏览器打开，后续可按需追加；
5. 安装包由 GitHub Actions 自动构建（见下方「八、打包与自动构建」），本地也可执行 `npm run dist`；
6. 仅支持 Windows。

---

## 八、打包与自动构建

- 本地打包：`npm run dist`，产物输出到 `release/`（仅安装版 `SniffKit-Setup-<版本>-x64.exe`，安装后自动创建桌面与开始菜单快捷方式）。
- 自动构建：推送到 `main` 分支或手动触发 GitHub Actions 工作流 **Build Windows**，构建完成后在运行记录页的 Artifacts 下载 `SniffKit-windows-x64`；推送 `v*` 标签时会自动创建 Release 并附上安装包。
- 仓库地址：<https://github.com/minglibanxue/remonitor>