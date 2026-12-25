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
| 手机抓包 | **USB 一线连**：内置 adb 引导（一键下载官方 platform-tools / 手动指定 adb.exe），一键建立 `adb reverse` 反向隧道并把手机全局 HTTP 代理设为 `127.0.0.1:<端口>`，无需连同一 WiFi、不怕路由器 AP 隔离、电脑换 IP 也不用重配；可把根证书一键推送到手机下载目录；root 机可一键把证书写进**系统证书区**（`<hash>.0`）；断开 / 退出应用时自动恢复手机代理 |
| 局域网抓包 | **同一 WiFi 免数据线**：额外开一个只做转发的端口 + 一个证书下载站，手机 / 平板 / 电视 / 模拟器把 HTTP 代理填成本机 IP 即可；手机上打开配置页就能下载证书（iOS 描述文件 / 安卓 `.crt` / 安卓系统证书 `<hash>.0`），不用再传文件；带 Windows 防火墙放行命令提示 |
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

### 5）抓手机上的包（USB 数据线，推荐）

![手机抓包面板](docs/phone-panel.png)

1. 数据线连上手机，手机里打开 **设置 → 开发者选项 → USB 调试**；弹窗点「允许」（没看到「开发者选项」就先连点「版本号」7 次解锁）；
2. 点界面右上角 **「手机 连接手机」** 打开面板；
3. 第一次用先点 **「下载并配置 adb」** —— 自动下载官方 platform-tools（约 12 MB，内置国内镜像 `googledownloads.cn`，失败自动换源）。也可以点「手动指定 adb.exe」选已有的 `platform-tools\adb.exe`；
4. 点 **「刷新设备」**，在列表里选中手机（未授权的会标黄，先去手机上点「允许」）；
5. 点 **「连接手机」**：程序自动做两件事 —— 建立 `adb reverse tcp:端口 tcp:端口` 反向隧道、把手机全局代理设为 `127.0.0.1:端口`。成功后手机上的网页 / App 请求会直接出现在 SniffKit 列表里；
6. 首次使用要装证书：点 **「推送证书到手机」**，证书会推到手机 `Download` 目录并自动打开「安全设置」页 ——
   - **小米 / 红米（HyperOS/MIUI）**：设置 → 隐私保护 → 特殊权限 → 加密与凭据 → 安装证书 → CA 证书；
   - **原生 / Pixel**：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书；
   - **华为 / 荣耀**：设置 → 安全 → 更多安全设置 → 加密和凭据 → 从存储设备安装；
   - 选「用于 VPN 和应用」之外要装成 **CA 证书**，装完在「信任的凭据 → 用户」里能看到 whistle 的证书即成功；
7. 用完点 **「断开手机」**（或直接退出 SniffKit）：程序会把手机代理改回 `:0` 并撤销隧道。**不用手动去改手机 WiFi 代理**。

> 为什么用 USB 隧道而不是「手机连电脑 IP」：不需要手机和电脑在同一 WiFi，不受路由器「AP 隔离」影响，笔记本换网络 / 换 IP 都不用重新配置，也不把代理暴露到局域网。
>
> 关于 App 的 HTTPS：Android 7 起普通 App 默认只信任系统证书，**用户安装的 CA 只对浏览器类生效**。要抓 App 的 HTTPS 需要把证书放进系统证书区（root 后 `adb push` 到 `/system/etc/security/cacerts`），或用 LSPosed 的 TrustMeAlready / JustTrustMe 之类模块；微信、银行类 App 还有证书固定（pinning），即使装了系统证书也可能只看到 CONNECT 隧道。这是 Android 的安全设计，不是工具的问题。

**root 机一键装系统证书**：面板第三步点 **「装进系统证书区（root）」**，程序会自动做 —— 用 `su` 取 root → 计算证书的 `subject_hash_old`（安卓要求文件名是 `<hash>.0`，名字错了系统直接忽略）→ 重新挂载 `/system` → 把证书写进 `/system/etc/security/cacerts/<hash>.0` 并 `chmod 644` → 校验写入结果。没有 root 会明确告诉你为什么做不了（Android 10+ 动态分区只读时，要用 Magisk 模块把证书挂进去）。

### 6）局域网模式（同一 WiFi，不用数据线）

![局域网抓包面板](docs/lan-panel.png)

适合 **iPhone / iPad / 电视 / 模拟器 / 别人电脑** —— 这些设备没法用 adb 一线连：

1. 手机和电脑连 **同一个 WiFi**；
2. 界面右上角「手机」→ 切到 **「局域网（同 WiFi）」** 页签 → 点 **「开启局域网抓包」**（会额外开两个端口：转发端口 = 抓包端口+1，证书下载端口 = 抓包端口+2，抓包内核本身仍只监听 `127.0.0.1`）；
3. 面板会给出 **代理地址**（本机 IP:端口）和 **配置页地址**，点「复制」；
4. 手机上把 WiFi 的 HTTP 代理改成面板里的地址：
   - **iPhone**：设置 → 无线局域网 → 点 WiFi 右侧 ⓘ → 配置代理 → 手动；
   - **安卓**：长按已连 WiFi → 修改网络 → 高级选项 → 代理 → 手动；
   - **模拟器 / 电视**：同样在它们的网络设置里填 HTTP 代理；
5. 手机浏览器打开 **配置页地址** → 下载并安装证书：
   - iOS 下的是 **描述文件**，装完还要去「设置 → 通用 → 关于本机 → 证书信任设置」把开关打开；
   - 安卓下 `.crt` 装成用户证书（浏览器够用），App 的 HTTPS 仍要系统证书（root，见上一节）；
6. 第一次开启时如果面板提示 **Windows 防火墙未放行**，按面板给的两行 `netsh` 命令，用「以管理员身份运行」的 PowerShell 执行一次即可（之后不用再执行）；
7. 用完点 **「关闭局域网抓包」**：两个端口立刻释放，本机对局域网不再有任何监听。

> 为什么用「中继端口 + 手机填代理」而不是让 whistle 直接监听 `0.0.0.0`：whistle 的监听地址只能在启动时决定，改一次就得重启内核（会话丢失、还要等十几秒）；中继按需开关，关掉即无暴露面。这也正是参考软件 HttpSpider「能抓手机」的做法 —— 它只是让 whistle 默认绑了全网卡，手机侧照样要手填代理 + 手装证书。
>
> 微信 / 小程序抓不到与工具无关：微信用自有 Mars 网络库，**不读系统代理**，自家流量走 **MMTLS 私有协议**，任何 HTTP 代理（Charles / Fiddler / whistle / HttpSpider）都解不开；小程序还会校验证书与签名。可行替代：用 **电脑版微信 + 全局抓包**（WinDivert 在网络层重定向，不依赖应用是否走代理）抓 `WeChatAppEx.exe` 的小程序请求 —— 部分云开发 / 云函数请求走 MMTLS，PC 端同样抓不到。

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
│  ├─ adb.js                  手机抓包：adb 发现/下载、设备列表、adb reverse 隧道、一键代理、证书推送、系统证书写入
│  ├─ lan.js                  局域网模式：TCP 中继（0.0.0.0 → 127.0.0.1）与证书下载站（crt/pem/mobileconfig/<hash>.0）
│  ├─ certhash.js             证书 subject_hash_old（安卓系统证书文件名，与 openssl 一致）
│  ├─ global-capture.js       WinDivert 全局抓包（koffi 调 DLL，重定向 + 回程还原）
│  ├─ sniff.js                资源分类（扩展名 / MIME / 魔数）与记录构建
│  └─ smoke.js                端到端冒烟测试（SNIFFKIT_SMOKE=1 时启用）
├─ src/                       渲染层（Vue 3 + Vite）
│  ├─ App.vue                 单页界面：工具栏 / 分类列表 / 详情面板
│  ├─ style.css               浅色主题样式（对齐 ChalkLee 设计语言）
│  └─ main.js / index.html
├─ bin/                       WinDivert.dll / WinDivert64.sys（来自开源 WinDivert 2.2）
├─ scripts/                   自测脚本（test-core / test-global-logic / test-adb / test-lan / run-smoke）
├─ docs/screenshot.png        界面截图（含 phone-panel.png / lan-panel.png）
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
        手机 ──USB/adb reverse──▶ 本机 127.0.0.1:8899（无需同一 WiFi）
        手机/平板/电视 ──WiFi 代理──▶ 0.0.0.0:8900（中继）──▶ 127.0.0.1:8899
        手机浏览器 ──▶ 0.0.0.0:8901（证书下载站：crt / mobileconfig / <hash>.0）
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
- `scripts/test-adb.js`：`adb devices -l` 输出解析、设备状态文案、adb 路径持久化、无设备 / 无 adb 时的错误码与中文提示、退出清理安全性；
- `scripts/test-lan.js`：本机网卡枚举、证书 `subject_hash_old` 与 `openssl x509 -subject_hash_old` 交叉校验、证书站各路由（配置页 / DER / PEM / iOS 描述文件内嵌证书 / `<hash>.0` 文件名）内容正确性、TCP 中继连通与端口释放；
- `scripts/test-sysproxy.js`：验证系统代理开启后目标指向 `127.0.0.1:<port>`，关闭后完整恢复原值；
- `scripts/run-smoke.js`：驱动真实窗口，校验渲染层行数、分类筛选、图片详情预览、工具栏按钮、状态条等，并产出 `scripts/smoke.png`。

---

## 七、已知限制（MVP 范围）

1. **全局抓包需管理员权限**：WinDivert 驱动加载需要管理员令牌；非管理员时界面会给出提示与「以管理员身份重启」按钮；
2. 全局模式目前只处理 **IPv4 + TCP 80/443**，IPv6 与其它端口不拦截；Whistle 侧对无 SNI / 无 Host 的直连 IP 请求只能按 `127.0.0.1` 处理；
3. HTTPS 解密依赖根证书：Windows 侧可一键安装；手机侧 **Android 支持用户证书（浏览器）与系统证书（root 一键写入）**，**iOS 现在也能装**（局域网模式里下描述文件，装完要在「证书信任设置」手动打开）；微信 / 小程序因 MMTLS 私有协议与证书固定，任何 HTTP 代理方案都抓不到明文，需改用电脑版微信 + 全局抓包；
4. 未包含资源下载器（m3u8 合并、ffmpeg 转码）与投屏 —— 当前提供复制链接 / 浏览器打开，后续可按需追加；
5. 安装包由 GitHub Actions 自动构建（见下方「八、打包与自动构建」），本地也可执行 `npm run dist`；
6. 仅支持 Windows。

---

## 八、打包与自动构建

- 本地打包：`npm run dist`，产物输出到 `release/`（仅安装版 `SniffKit-Setup-<版本>-x64.exe`，安装后自动创建桌面与开始菜单快捷方式）。
- 自动构建：推送到 `main` 分支或手动触发 GitHub Actions 工作流 **Build Windows**，构建完成后在运行记录页的 Artifacts 下载 `SniffKit-windows-x64`；推送 `v*` 标签时会自动创建 Release 并附上安装包。
- 仓库地址：<https://github.com/minglibanxue/remonitor>