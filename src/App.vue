<template>
  <div class="app">
    <!-- 顶栏 -->
    <header class="topbar">
      <div class="brand">
        <div class="logo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 12a8 8 0 0 1 8-8 8 8 0 0 1 8 8" />
            <path d="M4 12a8 8 0 0 0 8 8 8 8 0 0 0 8-8" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          </svg>
        </div>
        <div class="brand-text">
          <div class="brand-title">SniffKit</div>
          <div class="brand-sub">抓包分析 · 流量转发 · 资源嗅探</div>
        </div>
      </div>
      <div class="chips">
        <span class="chip" :class="state.proxyReady ? 'ok' : 'off'">
          <i class="dot"></i>抓包内核 {{ state.proxyReady ? '127.0.0.1:' + state.proxyPort : '未就绪' }}
        </span>
        <span class="chip" :class="state.systemProxyOn ? 'ok' : 'off'">
          <i class="dot"></i>系统代理 {{ state.systemProxyOn ? '开启' : '关闭' }}
        </span>
        <span class="chip" :class="state.globalCapture.running ? 'ok' : 'off'">
          <i class="dot"></i>全局抓包 {{ state.globalCapture.running ? '运行中' : '关闭' }}
        </span>
        <span class="chip" :class="state.forwarding.on ? 'fwd' : 'off'">
          <i class="dot"></i>流量转发 {{ state.forwarding.on ? '→ ' + state.forwarding.target : '关闭' }}
        </span>
        <button class="chip chip-act" :class="state.phone.connected ? 'ok' : 'off'" title="用数据线连接手机，抓手机上的包" @click="openPhone">
          <i class="dot"></i>手机 {{ state.phone.connected ? '已连接' : '连接手机' }}
        </button>
      </div>
    </header>

    <!-- 工具栏 -->
    <section class="toolbar">
      <div class="tool-group">
        <span class="group-label">抓包</span>
        <button class="btn primary" :class="{ 'btn-on': state.systemProxyOn }" :disabled="!state.proxyReady || busy.proxy" @click="toggleProxy">
          {{ state.systemProxyOn ? '■ 停止代理抓包' : '▶ 开始代理抓包' }}
        </button>
        <button class="btn" :class="{ 'btn-global-on': state.globalCapture.running }" :disabled="!state.proxyReady || busy.global" @click="toggleGlobal">
          {{ state.globalCapture.running ? '■ 停止全局抓包' : '▶ 开始全局抓包' }}
        </button>
        <span class="stat-mini" v-if="state.globalCapture.running && state.globalCapture.stats">
          已捕获 {{ state.globalCapture.stats.captured }} · 重定向 {{ state.globalCapture.stats.redirected }} · 还原 {{ state.globalCapture.stats.restored }}
        </span>
        <span class="stat-mini warn" v-if="state.globalCapture.running && state.globalCapture.lastError">错误: {{ state.globalCapture.lastError }}</span>
      </div>

      <div class="tool-group">
        <span class="group-label">证书</span>
        <button class="btn" :class="{ 'btn-ok': state.cert.installed }" :disabled="busy.cert" @click="installCert">
          {{ state.cert.installed ? '✓ 根证书已安装' : '安装根证书' }}
        </button>
        <button class="btn" :disabled="busy.cert" @click="exportCert">导出证书</button>
        <button class="btn ghost" v-if="state.cert.installed" :disabled="busy.cert" @click="uninstallCert">卸载</button>
      </div>

      <div class="tool-group forward">
        <span class="group-label">流量转发</span>
        <input
          class="input"
          v-model.trim="forwardInput"
          :disabled="state.forwarding.on"
          placeholder="目标地址，如 127.0.0.1:8888"
          @keyup.enter="toggleForward"
        />
        <button class="btn" :class="{ 'btn-fwd-on': state.forwarding.on }" @click="toggleForward">
          {{ state.forwarding.on ? '■ 关闭转发' : '开启转发' }}
        </button>
      </div>

      <div class="tool-group right">
        <button class="btn ghost" @click="clearAll">清空记录</button>
      </div>
    </section>

    <!-- 权限 / 错误提示横幅 -->
    <div class="banner" v-if="banner">
      <span class="banner-icon">!</span>
      <span class="banner-text">{{ banner }}</span>
      <button v-if="bannerAdmin" class="btn small primary" @click="restartAdmin">以管理员身份重启</button>
      <button class="banner-close" @click="banner = ''">×</button>
    </div>

    <!-- 主体 -->
    <main class="content">
      <!-- 左侧分类栏 -->
      <nav class="rail">
        <button
          v-for="t in TABS"
          :key="t.key"
          class="tab rail-item"
          :class="{ active: activeTab === t.key, ['tab-' + t.key]: true }"
          :title="t.label + '（' + (counts[t.key] || 0) + '）'"
          @click="activeTab = t.key"
        >
          <span class="rail-icon" v-html="ICONS[t.key]"></span>
          <span class="rail-label">{{ t.label }}</span>
          <span class="rail-count">{{ counts[t.key] || 0 }}</span>
        </button>
      </nav>

      <!-- 请求列表 -->
      <section class="list-pane">
        <div class="pane-head">
          <div class="pane-title">
            <strong>{{ activeTab === 'all' ? '全部请求' : tabPlain }}</strong>
            <span>{{ filtered.length }} 条</span>
          </div>
          <div class="search-box">
            <input class="input search" v-model.trim="keyword" placeholder="搜索域名 / 路径 / 关键字" />
            <button class="btn small" @click="copyVisibleUrls" :disabled="!filtered.length" title="复制当前筛选结果的全部链接">复制链接</button>
          </div>
        </div>

        <div class="list-head">
          <span class="col-status">状态</span>
          <span class="col-method">方法</span>
          <span class="col-url">请求地址</span>
          <span class="col-kind">类型</span>
          <span class="col-size">大小</span>
          <span class="col-ops">操作</span>
        </div>

        <div class="list-body" ref="listBodyRef" @scroll="hideHover">
          <div v-if="!filtered.length" class="empty">
            <div class="empty-icon" v-html="ICONS.all"></div>
            <div class="empty-title">暂无{{ tabLabel }}数据</div>
            <div class="empty-desc">
              点击上方「开始代理抓包」抓取系统浏览器 / 应用的 HTTP(S) 流量；<br />
              或点击「开始全局抓包」抓取本机全部 80/443 流量（需管理员权限）。
            </div>
          </div>

          <div
            v-for="row in visibleRows"
            :key="row.id"
            class="row"
            :class="{ active: row.id === selectedId, pending: row.pending }"
            @click="selectRow(row)"
            @mouseenter="onRowEnter(row, $event)"
            @mousemove="onRowMove($event)"
            @mouseleave="hideHover"
          >
            <span class="col-status">
              <span class="status-pill" :class="statusClass(row.status)">{{ row.pending ? '···' : row.status }}</span>
            </span>
            <span class="col-method"><span class="method-tag" :class="'m-' + row.method">{{ row.method }}</span></span>
            <span class="col-url">
              <span class="u-host">{{ row.isHttps ? '🔒' : '' }} {{ row.host }}</span>
              <span class="u-path">{{ row.path }}</span>
            </span>
            <span class="col-kind">
              <img v-if="row.thumb" class="thumb" :src="row.thumb" alt="" />
              <span v-else-if="row.category === 'video'" class="kind-ico">▶</span>
              <span v-else-if="row.category === 'ebook'" class="kind-ico">▤</span>
              <span v-if="row.kind" class="kind-tag" :class="'cat-' + row.category + (row.isStream ? ' stream' : '')">{{ row.kind }}</span>
            </span>
            <span class="col-size">{{ fmtSize(row.size) }}</span>
            <span class="col-ops">
              <button class="op-btn" title="复制地址" @click.stop="copyUrl(row.url)">复制</button>
              <button class="op-btn" title="在浏览器打开" @click.stop="openUrl(row.url)">打开</button>
            </span>
          </div>
          <div v-if="filtered.length > MAX_RENDER" class="more-hint">
            仅显示最新的 {{ MAX_RENDER }} 条（共 {{ filtered.length }} 条），可用搜索缩小范围
          </div>
        </div>
      </section>

      <!-- 右侧详情 -->
      <section class="detail-pane">
        <div v-if="!detail" class="detail-empty">
          <div class="detail-empty-icon" v-html="ICONS.image"></div>
          <div class="detail-empty-title">选择左侧任意一条请求查看详情</div>
          <div class="detail-empty-sub">支持查看请求 / 响应头、响应内容预览、图片缩略图等</div>
        </div>

        <template v-else>
          <div class="detail-head">
            <div class="detail-title">
              <span class="method-tag" :class="'m-' + detail.method">{{ detail.method }}</span>
              <span class="status-pill" :class="statusClass(detail.status)">{{ detail.status != null ? detail.status : '···' }}</span>
              <span class="kind-tag" :class="'cat-' + detail.category + (detail.isStream ? ' stream' : '')" v-if="detail.kind">{{ detail.kind }}</span>
              <span class="detail-size">{{ fmtSize(detail.size) }}</span>
              <span class="detail-dur" v-if="detail.duration">{{ detail.duration }} ms</span>
            </div>
            <div class="detail-url">{{ detail.url }}</div>
            <div class="detail-actions">
              <button class="btn small primary" @click="copyUrl(detail.url)">复制地址</button>
              <button class="btn small" @click="openUrl(detail.url)">浏览器打开</button>
              <button class="btn small ghost" @click="copyDetailCurl">复制 cURL</button>
            </div>
          </div>

          <div class="detail-tabs">
            <button v-for="t in DETAIL_TABS" :key="t.key" class="dtab" :class="{ active: detailTab === t.key }" @click="detailTab = t.key">
              {{ t.label }}
            </button>
          </div>

          <div class="detail-body">
            <!-- 概览 -->
            <template v-if="detailTab === 'overview'">
              <div class="kv-grid">
                <div class="kv" v-for="kv in overviewRows" :key="kv[0]">
                  <div class="kv-k">{{ kv[0] }}</div>
                  <div class="kv-v">{{ kv[1] }}</div>
                </div>
              </div>
            </template>

            <!-- 请求头 -->
            <template v-else-if="detailTab === 'req'">
              <div class="headers">
                <div class="hrow" v-for="h in headerRows(detail.detail.reqHeaders)" :key="h[0]">
                  <span class="hk">{{ h[0] }}</span><span class="hv">{{ h[1] }}</span>
                </div>
                <div v-if="!headerRows(detail.detail.reqHeaders).length" class="muted">无请求头</div>
              </div>
              <template v-if="detail.detail.reqText">
                <div class="section-title">请求体</div>
                <pre class="code-block">{{ prettyText(detail.detail.reqText) }}</pre>
              </template>
            </template>

            <!-- 响应头 -->
            <template v-else-if="detailTab === 'res'">
              <div class="headers">
                <div class="hrow" v-for="h in headerRows(detail.detail.resHeaders)" :key="h[0]">
                  <span class="hk">{{ h[0] }}</span><span class="hv">{{ h[1] }}</span>
                </div>
                <div v-if="!headerRows(detail.detail.resHeaders).length" class="muted">无响应头</div>
              </div>
            </template>

            <!-- 响应内容 -->
            <template v-else-if="detailTab === 'body'">
              <div v-if="detail.detail.previewType === 'image' && detail.detail.thumb" class="img-preview">
                <img :src="detail.detail.thumb" alt="preview" />
              </div>
              <pre v-else-if="detail.detail.text" class="code-block">{{ prettyText(detail.detail.text) }}</pre>
              <div v-else class="muted binary-hint">
                该响应为二进制内容（{{ detail.mime || detail.kind || '未知类型' }}，{{ fmtSize(detail.size) }}），暂不支持文本预览。<br />
                图片可在「图片」分类中查看缩略图；其它资源可点击「浏览器打开」查看。
              </div>
            </template>
          </div>
        </template>
      </section>
    </main>

    <!-- 手机抓包面板 -->
    <div v-if="phoneOpen" class="modal-mask" @click.self="closePhone">
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            手机抓包
            <span class="modal-sub">{{ phoneTab === 'usb' ? 'USB 数据线 · 自动配置代理' : '同一 WiFi · 局域网代理' }}</span>
          </div>
          <button class="modal-close" title="关闭" @click="closePhone">×</button>
        </div>

        <div class="modal-body">
          <div class="mode-tabs">
            <button class="mode-tab" :class="{ active: phoneTab === 'usb' }" @click="switchPhoneTab('usb')">USB 数据线</button>
            <button class="mode-tab" :class="{ active: phoneTab === 'lan' }" @click="switchPhoneTab('lan')">局域网（同 WiFi）</button>
          </div>

          <template v-if="phoneTab === 'usb'">
          <div class="phone-status" :class="state.phone.connected ? 'on' : (state.phone.adbFound ? 'idle' : 'bad')">
            <span class="ps-dot"></span>
            <span v-if="state.phone.connected">
              已连接 {{ state.phone.model || state.phone.serial }} · 手机代理 → 127.0.0.1:{{ state.phone.port }}
            </span>
            <span v-else-if="!state.phone.adbFound">未找到 adb，请先完成「第一步」</span>
            <span v-else>未连接手机</span>
          </div>

          <ol class="steps">
            <li>数据线连上手机，打开「开发者选项 → USB 调试」，手机弹窗点「允许」。</li>
            <li>点「连接手机」：自动建立反向隧道并把手机代理设为 127.0.0.1:端口，不用手点 WiFi 设置。</li>
            <li>首次使用点「推送证书到手机」，再在手机上安装并信任根证书。</li>
          </ol>

          <div class="phone-section">
            <div class="phone-section-head">
              <span>第一步 · adb 工具</span>
              <span class="phone-path" v-if="state.phone.adbPath">{{ state.phone.adbPath }}</span>
            </div>
            <div class="phone-actions">
              <button class="btn small" :disabled="phoneBusy.adb" @click="setupAdb">下载并配置 adb</button>
              <button class="btn small ghost" :disabled="phoneBusy.adb" @click="chooseAdb">手动指定 adb.exe</button>
            </div>
            <div class="phone-progress" v-if="phoneProgress">{{ phoneProgress }}</div>
          </div>

          <div class="phone-section">
            <div class="phone-section-head">
              <span>第二步 · 选择手机</span>
              <button class="btn small ghost" :disabled="phoneBusy.devices" @click="refreshDevices">
                {{ phoneBusy.devices ? '读取中…' : '刷新设备' }}
              </button>
            </div>
            <div class="dev-list" v-if="state.phone.devices.length">
              <label
                v-for="d in state.phone.devices"
                :key="d.serial"
                class="dev"
                :class="{ active: phoneSerial === d.serial, dis: d.state !== 'device' }"
              >
                <input type="radio" :value="d.serial" v-model="phoneSerial" :disabled="d.state !== 'device'" />
                <span class="dev-model">{{ d.model }}</span>
                <span class="dev-serial">{{ d.serial }}</span>
                <span class="dev-state" :class="d.state === 'device' ? 'ok' : 'warn'">{{ d.stateLabel }}</span>
              </label>
            </div>
            <div class="muted" v-else-if="phoneBusy.devices">正在读取设备…</div>
            <div class="muted" v-else>暂无设备：插上数据线并打开 USB 调试后点击「刷新设备」</div>
          </div>

          <div class="phone-section">
            <div class="phone-section-head"><span>第三步 · 连接 / 证书</span></div>
            <div class="phone-actions">
              <button class="btn primary" v-if="!state.phone.connected" :disabled="phoneBusy.connect || !state.proxyReady" @click="connectPhone">连接手机</button>
              <button class="btn" v-else :disabled="phoneBusy.connect" @click="disconnectPhone">断开手机</button>
              <button class="btn" :disabled="phoneBusy.cert" @click="pushCert">推送证书到手机</button>
              <button class="btn ghost" :disabled="phoneBusy.sysCert" @click="pushSystemCert" title="需要手机已 root">
                {{ phoneBusy.sysCert ? '写入中…' : '装进系统证书区（root）' }}
              </button>
            </div>
            <div class="phone-warn" v-if="state.phone.lastError">{{ state.phone.lastError }}</div>
            <div class="phone-warn warn-soft" v-if="state.phone.warning">{{ state.phone.warning }}</div>
            <div class="syscert-ok" v-if="sysCertDone">{{ sysCertDone }}</div>
          </div>

          <div class="phone-note">
            手机流量经 USB 隧道进入本机抓包内核，抓到的请求与电脑的混在同一列表，用搜索框按域名过滤即可。<br />
            Android 7+ 上普通 App 默认不信任用户安装的证书（浏览器可以）：要抓 App 的 HTTPS 需把证书装进系统证书区（root 或 LSPosed 模块），属系统限制。
          </div>
          </template>

          <template v-else>
            <div class="phone-status" :class="state.lan.enabled ? 'on' : 'idle'">
              <span class="ps-dot"></span>
              <span v-if="state.lan.enabled">已开启 · 手机代理填 {{ state.lan.proxyAddress }}</span>
              <span v-else>未开启：开启后手机连同一个 WiFi、把代理指向本机即可抓包</span>
            </div>

            <div class="phone-section">
              <div class="phone-section-head"><span>第一步 · 开启局域网抓包</span></div>
              <div class="phone-actions">
                <button class="btn primary" v-if="!state.lan.enabled" :disabled="phoneBusy.lan || !state.proxyReady" @click="enableLan">开启局域网抓包</button>
                <button class="btn" v-else :disabled="phoneBusy.lan" @click="disableLan">关闭局域网抓包</button>
                <button class="btn ghost" v-if="state.lan.enabled" @click="previewGuide">在本机预览配置页</button>
              </div>
              <div class="phone-warn" v-if="state.lan.lastError">{{ state.lan.lastError }}</div>
            </div>

            <template v-if="state.lan.enabled">
              <div class="phone-section">
                <div class="phone-section-head"><span>第二步 · 手机 WiFi 里填代理</span></div>
                <div class="lan-row">
                  <span class="lan-label">代理服务器</span>
                  <code class="lan-val">{{ state.lan.proxyAddress }}</code>
                  <button class="btn small ghost" @click="copyText(state.lan.proxyAddress)">复制</button>
                </div>
                <ol class="steps">
                  <li>iPhone：设置 → 无线局域网 → 点当前 WiFi 右侧 ⓘ → 配置代理 → 手动 → 填上面的地址</li>
                  <li>安卓：长按已连 WiFi → 修改网络 → 高级选项 → 代理 → 手动 → 填上面的地址</li>
                  <li>模拟器 / 电视 / 平板：同样在它们的网络设置里填 HTTP 代理</li>
                </ol>
                <div class="lan-ips" v-if="state.lan.ips.length">
                  <span class="lan-label">本机网卡</span>
                  <span v-for="ip in state.lan.ips" :key="ip.address" class="lan-ip" :class="{ virtual: ip.virtual }">
                    {{ ip.address }}<em>{{ ip.name }}</em>
                  </span>
                </div>
              </div>

              <div class="phone-section">
                <div class="phone-section-head"><span>第三步 · 手机上装证书</span></div>
                <div class="lan-row">
                  <span class="lan-label">配置页</span>
                  <code class="lan-val">{{ state.lan.guideUrl }}</code>
                  <button class="btn small ghost" @click="copyText(state.lan.guideUrl)">复制</button>
                </div>
                <div class="lan-row">
                  <span class="lan-label">iOS 描述文件</span>
                  <code class="lan-val">{{ state.lan.mobileconfigUrl }}</code>
                  <button class="btn small ghost" @click="copyText(state.lan.mobileconfigUrl)">复制</button>
                </div>
                <div class="phone-note" style="margin-top:10px">
                  手机浏览器打开配置页 → 下载并安装证书。iPhone 装完还要去「设置 → 通用 → 关于本机 → 证书信任设置」把开关打开；安卓用户证书只对浏览器有效，App 的 HTTPS 仍需系统证书（root）。
                </div>
              </div>

              <div class="phone-warn warn-soft" v-if="state.lan.firewall && state.lan.firewall !== 'ok'">
                Windows 防火墙可能会拦掉手机发来的连接。用「以管理员身份运行」的 PowerShell 执行下面命令（执行一次即可，之后不用再执行）：
                <div class="fw-cmd" v-for="c in state.lan.firewallCommands" :key="c"><code>{{ c }}</code></div>
                <button class="btn small ghost" @click="copyText(state.lan.firewallCommands.join('\r\n'))">复制全部命令</button>
              </div>
            </template>

            <div class="phone-note">
              局域网模式在本机额外开两个端口：转发端口（{{ state.lan.relayPort || '抓包端口+1' }}）和证书下载端口（{{ state.lan.certPort || '抓包端口+2' }}），抓包内核本身仍只监听 127.0.0.1，关闭即全部撤掉。<br />
              微信 / 小程序抓不到是协议限制：微信用自有 Mars 网络库，不读系统代理，自家流量是 MMTLS 私有协议，任何 HTTP 代理软件都解不开。要抓小程序请用电脑版微信配合「全局抓包」。
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- 图片行悬浮缩略图 -->
    <Teleport to="body">
      <div v-if="hover.show" class="hover-thumb" :style="{ left: hover.x + 'px', top: hover.y + 'px' }">
        <div class="hover-thumb-img"><img :src="hover.src" alt="" /></div>
        <div class="hover-thumb-meta">
          <span class="kind-tag cat-image">{{ hover.kind }}</span>
          <span>{{ hover.size }}</span>
        </div>
      </div>
    </Teleport>

    <!-- Toast -->
    <div class="toasts">
      <transition-group name="toast">
        <div v-for="t in toasts" :key="t.id" class="toast" :class="'toast-' + t.type">{{ t.msg }}</div>
      </transition-group>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, shallowRef, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';

const TABS = [
  { key: 'all', label: '全部' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'ebook', label: '电子书' },
  { key: 'json', label: 'JSON' },
  { key: 'other', label: '其他' },
];
const DETAIL_TABS = [
  { key: 'overview', label: '概览' },
  { key: 'req', label: '请求头' },
  { key: 'res', label: '响应头' },
  { key: 'body', label: '响应内容' },
];
const ICONS = {
  all: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l4.5-4.2 3.5 3 3-2.4L20 17.2"/></svg>',
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="12.5" height="13" rx="2.5"/><path d="M15.5 10.2l5-2.7v9l-5-2.7"/></svg>',
  ebook: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5C10.5 5.3 8.5 4.8 5 4.8v13c3.5 0 5.5.5 7 1.7 1.5-1.2 3.5-1.7 7-1.7v-13c-3.5 0-5.5.5-7 1.7z"/><path d="M12 6.5v13"/></svg>',
  json: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4.5H8A1.5 1.5 0 0 0 6.5 6v3.3a2 2 0 0 1-2 2 2 2 0 0 1 2 2V16.5A1.5 1.5 0 0 0 8 18h1"/><path d="M15 4.5h1A1.5 1.5 0 0 1 17.5 6v3.3a2 2 0 0 0 2 2 2 2 0 0 0-2 2V16.5A1.5 1.5 0 0 1 16 18h-1"/><circle cx="10" cy="9.6" r=".8" fill="currentColor" stroke="none"/><circle cx="14" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="10" cy="14.4" r=".8" fill="currentColor" stroke="none"/></svg>',
  other: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7.5h6l1.8 2H19.5v9.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M4.5 7.5V6A1.5 1.5 0 0 1 6 4.5h4l1.8 2"/></svg>',
};
const MAX_RENDER = 800;

const api = window.sniffkit;

const state = ref({
  proxyPort: 0,
  proxyReady: false,
  systemProxyOn: false,
  globalCapture: { running: false, stats: null, lastError: '' },
  forwarding: { on: false, target: '' },
  cert: { installed: false, subject: '', path: '' },
  isAdmin: false,
  phone: {
    connected: false, serial: '', model: '', port: 0,
    adbFound: false, adbPath: '', devices: [], lastError: '', warning: '',
  },
  lan: {
    enabled: false, relayPort: 0, certPort: 0, ips: [],
    proxyAddress: '', guideUrl: '', certUrl: '', mobileconfigUrl: '', certHash: '',
    firewall: '', firewallCommands: [], lastError: '',
  },
});

const sessions = ref([]);
const indexById = new Map();
const selectedId = ref(null);
const detail = ref(null);
const detailTab = ref('overview');
const activeTab = ref('all');
const keyword = ref('');
const forwardInput = ref('');
const banner = ref('');
const bannerAdmin = ref(false);
const toasts = ref([]);
const busy = reactive({ proxy: false, global: false, cert: false });
const listBodyRef = ref(null);

// ── 手机抓包面板 ────────────────────────────────────────────────────────────
const phoneOpen = ref(false);
const phoneTab = ref('usb');
const phoneSerial = ref('');
const phoneProgress = ref('');
const sysCertDone = ref('');
const phoneBusy = reactive({ devices: false, connect: false, cert: false, adb: false, sysCert: false, lan: false });
let offPhoneProgress = null;

async function openPhone() {
  phoneOpen.value = true;
  if (phoneTab.value === 'lan') await refreshLan();
  else await refreshDevices();
}

function closePhone() {
  phoneOpen.value = false;
  phoneProgress.value = '';
}

async function switchPhoneTab(tab) {
  phoneTab.value = tab;
  if (tab === 'lan') await refreshLan();
  else await refreshDevices();
}

async function refreshLan() {
  try {
    const r = await api.lanStatus();
    if (r && r.lan) state.value = Object.assign({}, state.value, { lan: r.lan });
  } catch (e) { /* ignore */ }
}

function copyText(text) {
  const t = String(text == null ? '' : text);
  if (!t) return;
  api.copy(t);
  notify('已复制：' + (t.length > 48 ? t.slice(0, 48) + '…' : t), 'success', 2200);
}

async function enableLan() {
  if (phoneBusy.lan) return;
  phoneBusy.lan = true;
  try {
    const r = await api.lanEnable();
    if (r.ok) {
      notify('局域网抓包已开启：手机代理填 ' + r.lan.proxyAddress, 'success', 5200);
      if (r.lan.firewall && r.lan.firewall !== 'ok') {
        notify('提示：Windows 防火墙未放行，手机可能连不上，见面板里的命令', 'info', 6000);
      }
    } else {
      notify('开启失败：' + (r.message || '未知错误'), 'error', 6000);
    }
  } finally {
    phoneBusy.lan = false;
  }
}

async function disableLan() {
  if (phoneBusy.lan) return;
  phoneBusy.lan = true;
  try {
    const r = await api.lanDisable();
    if (r.ok) notify('已关闭局域网抓包（端口已释放）', 'success');
  } finally {
    phoneBusy.lan = false;
  }
}

async function previewGuide() {
  const r = await api.lanPreview();
  if (!r.ok) notify(r.message || '预览失败', 'error');
}

async function pushSystemCert() {
  if (phoneBusy.sysCert) return;
  phoneBusy.sysCert = true;
  sysCertDone.value = '';
  try {
    const r = await api.phonePushSystemCert();
    if (r.ok) {
      sysCertDone.value = '已写入系统证书：' + r.info.path + '（重启手机或在「设置 → 安全 → 信任的凭据 → 系统」里确认）';
      notify('系统证书写入成功：' + r.info.name, 'success', 6000);
    } else {
      notify('写入失败：' + (r.message || ''), 'error', 9000);
    }
  } finally {
    phoneBusy.sysCert = false;
  }
}

async function refreshDevices() {
  if (phoneBusy.devices) return;
  phoneBusy.devices = true;
  try {
    const r = await api.phoneDevices();
    if (!r.ok && r.message) {
      if (r.code !== 'ADB_MISSING') notify(r.message, 'error', 4200);
    }
    const list = (r.devices || (r.phone && r.phone.devices) || []).filter((d) => d.state === 'device');
    if (!phoneSerial.value && list.length) phoneSerial.value = list[0].serial;
    if (phoneSerial.value && !list.some((d) => d.serial === phoneSerial.value)) phoneSerial.value = list.length ? list[0].serial : '';
  } finally {
    phoneBusy.devices = false;
  }
}

async function connectPhone() {
  if (phoneBusy.connect) return;
  phoneBusy.connect = true;
  try {
    const r = await api.phoneConnect(phoneSerial.value);
    if (r.ok) {
      notify('手机已连接：' + (r.phone.model || r.phone.serial) + '，现在打开手机上的网页或 App 即可看到请求', 'success', 4200);
    } else {
      notify('连接失败：' + (r.message || '未知错误'), 'error', 5200);
    }
  } finally {
    phoneBusy.connect = false;
  }
}

async function disconnectPhone() {
  if (phoneBusy.connect) return;
  phoneBusy.connect = true;
  try {
    const r = await api.phoneDisconnect();
    if (r.ok) notify('已断开手机，手机代理已恢复', 'success');
    else notify('断开失败：' + (r.message || ''), 'error');
  } finally {
    phoneBusy.connect = false;
  }
}

async function pushCert() {
  if (phoneBusy.cert) return;
  phoneBusy.cert = true;
  try {
    const r = await api.phonePushCert();
    if (r.ok) notify('证书已推送到手机 ' + r.info.remote + '，请按手机提示安装并信任', 'success', 5200);
    else notify('推送失败：' + (r.message || ''), 'error', 4800);
  } finally {
    phoneBusy.cert = false;
  }
}

async function setupAdb() {
  if (phoneBusy.adb) return;
  phoneBusy.adb = true;
  phoneProgress.value = '准备下载…';
  try {
    const r = await api.phoneSetupAdb();
    if (r.ok) {
      notify('adb 已就绪：' + r.path, 'success', 4200);
      phoneProgress.value = '';
      await refreshDevices();
    } else {
      notify('配置 adb 失败：' + (r.message || ''), 'error', 5200);
    }
  } finally {
    phoneBusy.adb = false;
  }
}

async function chooseAdb() {
  if (phoneBusy.adb) return;
  phoneBusy.adb = true;
  try {
    const r = await api.phoneChooseAdb();
    if (r.ok) {
      notify('已使用 adb：' + r.path, 'success');
      await refreshDevices();
    } else if (!r.canceled) notify(r.message || '未识别到可用的 adb.exe', 'error', 4200);
  } finally {
    phoneBusy.adb = false;
  }
}

let toastSeq = 0;
function notify(msg, type = 'info', ms = 3200) {
  const id = ++toastSeq;
  toasts.value.push({ id, msg, type });
  setTimeout(() => {
    const i = toasts.value.findIndex((t) => t.id === id);
    if (i >= 0) toasts.value.splice(i, 1);
  }, ms);
}

function setBanner(msg, admin = false) {
  banner.value = msg || '';
  bannerAdmin.value = !!admin;
}

// ── 数据合并 ────────────────────────────────────────────────────────────────
function applyBatch(list) {
  if (!Array.isArray(list) || !list.length) return;
  const arr = sessions.value;
  for (const item of list) {
    const idx = indexById.get(item.id);
    if (idx != null && arr[idx]) {
      arr[idx] = Object.assign({}, arr[idx], item);
    } else {
      indexById.set(item.id, arr.length);
      arr.push(item);
    }
  }
  // 若当前选中项被更新，刷新详情
  if (selectedId.value && list.some((x) => x.id === selectedId.value)) {
    refreshDetail(selectedId.value);
  }
}

function applyRemove(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const rm = new Set(ids);
  const arr = sessions.value.filter((s) => !rm.has(s.id));
  rebuildIndex(arr);
  sessions.value = arr;
}

function rebuildIndex(arr) {
  indexById.clear();
  arr.forEach((s, i) => indexById.set(s.id, i));
}

function resetAll() {
  sessions.value = [];
  indexById.clear();
  selectedId.value = null;
  detail.value = null;
}

// ── 过滤 / 统计 ─────────────────────────────────────────────────────────────
const counts = computed(() => {
  const c = { all: 0, image: 0, video: 0, ebook: 0, json: 0, other: 0 };
  for (const s of sessions.value) {
    c.all++;
    if (c[s.category] != null) c[s.category]++;
    else c.other++;
  }
  return c;
});

const filtered = computed(() => {
  const kw = keyword.value.toLowerCase();
  const tab = activeTab.value;
  const out = [];
  for (let i = sessions.value.length - 1; i >= 0; i--) {
    const s = sessions.value[i];
    if (tab !== 'all' && s.category !== tab) continue;
    if (kw && !(s.url || '').toLowerCase().includes(kw) && !(s.kind || '').toLowerCase().includes(kw)) continue;
    out.push(s);
    if (out.length >= MAX_RENDER * 2) break;
  }
  return out;
});

const visibleRows = computed(() => filtered.value.slice(0, MAX_RENDER));

const tabLabel = computed(() => {
  const t = TABS.find((x) => x.key === activeTab.value);
  const name = t && t.key !== 'all' ? '「' + t.label + '」' : '';
  return name;
});

const tabPlain = computed(() => {
  const t = TABS.find((x) => x.key === activeTab.value);
  return t ? t.label : '';
});

// ── 详情 ────────────────────────────────────────────────────────────────────
async function refreshDetail(id) {
  try {
    const d = await api.getDetail(id);
    if (d && selectedId.value === id) detail.value = d;
  } catch (e) { /* ignore */ }
}

async function selectRow(row) {
  selectedId.value = row.id;
  detailTab.value = 'overview';
  const local = await api.getDetail(row.id);
  if (selectedId.value === row.id) detail.value = local;
}

const overviewRows = computed(() => {
  const d = detail.value;
  if (!d) return [];
  const rows = [
    ['请求地址', d.url],
    ['方法', d.method],
    ['状态', d.status != null ? d.status + ' ' + (d.statusText || '') : '进行中'],
    ['资源类型', (categoryLabel(d.category) || '-') + (d.kind ? ' / ' + d.kind : '') + (d.isStream ? '（流媒体）' : '')],
    ['MIME', d.mime || '-'],
    ['响应大小', fmtSize(d.size)],
    ['请求大小', fmtSize(d.reqSize)],
    ['耗时', d.duration ? d.duration + ' ms' : '-'],
    ['开始时间', d.startTime ? new Date(d.startTime).toLocaleString() : '-'],
    ['协议', (d.useH2 ? 'HTTP/2 ' : '') + (d.httpVersion || (d.url.startsWith('https') ? 'HTTPS' : 'HTTP'))],
    ['服务器 IP', d.remoteIp || '-'],
    ['客户端 IP', d.clientIp || '-'],
  ];
  return rows;
});

function headerRows(obj) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj);
}

function prettyText(text) {
  if (!text) return '';
  const t = String(text).trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch (e) { /* ignore */ }
  }
  return text;
}

// ── 状态 / 工具函数 ─────────────────────────────────────────────────────────
function fmtSize(n) {
  if (n == null) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}
function statusClass(s) {
  if (s == null) return 'st-pending';
  if (s < 300) return 'st-2xx';
  if (s < 400) return 'st-3xx';
  if (s < 500) return 'st-4xx';
  return 'st-5xx';
}
function categoryLabel(c) {
  return { image: '图片', video: '视频', ebook: '电子书', json: 'JSON', other: '其他' }[c] || '';
}

// ── 操作 ────────────────────────────────────────────────────────────────────
async function toggleProxy() {
  if (busy.proxy) return;
  busy.proxy = true;
  try {
    const r = state.value.systemProxyOn ? await api.stopProxy() : await api.startProxy();
    if (!r.ok) {
      notify('操作失败：' + (r.message || '未知错误'), 'error');
    } else {
      notify(state.value.systemProxyOn ? '已开启系统代理抓包，请确保已安装根证书' : '已停止代理抓包，系统代理已恢复', 'success');
    }
  } finally {
    busy.proxy = false;
  }
}

async function toggleGlobal() {
  if (busy.global) return;
  busy.global = true;
  setBanner('');
  try {
    if (state.value.globalCapture.running) {
      const r = await api.stopGlobal();
      if (r.ok) notify('已停止全局抓包', 'success');
      return;
    }
    const r = await api.startGlobal();
    if (!r.ok) {
      if (r.code === 'ADMIN_REQUIRED') {
        setBanner('全局抓包需要管理员权限：请点击右侧按钮以管理员身份重启 SniffKit（或者右键 exe → 以管理员身份运行）。', true);
      } else {
        setBanner('全局抓包启动失败：' + (r.message || '未知错误'), false);
      }
      notify(r.message || '全局抓包启动失败', 'error');
    } else {
      notify('全局抓包已开启：本机发往 80/443 的流量正在被重定向到 SniffKit', 'success', 4000);
    }
  } finally {
    busy.global = false;
  }
}

async function restartAdmin() {
  await api.restartAdmin();
}

async function installCert() {
  if (busy.cert) return;
  busy.cert = true;
  try {
    notify('如系统弹出安全警告，请点击「是」以信任 SniffKit 根证书...', 'info');
    const r = await api.installCert();
    if (r.ok) notify('根证书已安装到当前用户的受信任根证书存储区', 'success');
    else notify('安装失败：' + (r.message || '请在弹窗中点击“是”'), 'error');
  } finally {
    busy.cert = false;
  }
}

async function uninstallCert() {
  if (busy.cert) return;
  busy.cert = true;
  try {
    const r = await api.uninstallCert();
    if (r.ok) notify('根证书已卸载', 'success');
    else notify('卸载失败：' + (r.message || ''), 'error');
  } finally {
    busy.cert = false;
  }
}

async function exportCert() {
  if (busy.cert) return;
  busy.cert = true;
  try {
    const r = await api.exportCert();
    if (r.ok) notify('证书已导出到：' + r.path, 'success', 4200);
    else if (!r.canceled) notify('导出失败：' + (r.message || ''), 'error');
  } finally {
    busy.cert = false;
  }
}

async function toggleForward() {
  try {
    if (state.value.forwarding.on) {
      const r = await api.setForward(false, '');
      if (r.ok) notify('已关闭流量转发', 'success');
      else notify('操作失败：' + (r.message || ''), 'error');
      return;
    }
    const target = forwardInput.value;
    if (!/^[^\s:]+:\d{1,5}$/.test(target)) {
      notify('请输入正确的目标地址，例如 127.0.0.1:8888（Fiddler / Charles 等抓包工具的代理地址）', 'error', 4000);
      return;
    }
    const r = await api.setForward(true, target);
    if (r.ok) notify('流量转发已开启：所有抓到的流量将同时转发给 ' + target, 'success', 4000);
    else notify('开启失败：' + (r.message || ''), 'error');
  } catch (e) {
    notify('操作失败：' + (e.message || e), 'error');
  }
}

async function clearAll() {
  await api.clearSessions();
  resetAll();
  notify('已清空记录', 'success');
}

async function copyUrl(url) {
  await api.copy(url);
  notify('已复制链接到剪贴板', 'success', 1600);
}

async function openUrl(url) {
  const r = await api.openExternal(url);
  if (!r.ok) notify(r.message || '无法打开链接', 'error');
}

async function copyVisibleUrls() {
  if (!filtered.value.length) return;
  const text = filtered.value.map((s) => s.url).join('\n');
  await api.copy(text);
  notify('已复制 ' + filtered.value.length + ' 条链接到剪贴板', 'success', 2200);
}

async function copyDetailCurl() {
  const d = detail.value;
  if (!d) return;
  const headers = d.detail.reqHeaders || {};
  let cmd = 'curl -X ' + d.method + ' ' + JSON.stringify(d.url);
  for (const [k, v] of Object.entries(headers)) {
    if (/^(content-length|host|connection|accept-encoding)$/i.test(k)) continue;
    cmd += ' \\\n  -H ' + JSON.stringify(k + ': ' + v);
  }
  if (d.detail.reqText) cmd += ' \\\n  --data-raw ' + JSON.stringify(d.detail.reqText);
  await api.copy(cmd);
  notify('已复制 cURL 命令', 'success', 1800);
}

// ── 图片悬浮缩略图 ──────────────────────────────────────────────────────────
const hover = reactive({ show: false, src: '', kind: '', size: '', x: 0, y: 0 });
const HOVER_BOX_W = 310;
const HOVER_BOX_H = 300;

function positionHover(e) {
  let x = e.clientX + 18;
  let y = e.clientY + 18;
  if (x + HOVER_BOX_W > window.innerWidth - 8) x = Math.max(8, e.clientX - HOVER_BOX_W - 18);
  if (y + HOVER_BOX_H > window.innerHeight - 8) y = Math.max(8, window.innerHeight - HOVER_BOX_H - 8);
  hover.x = x;
  hover.y = y;
}
function onRowEnter(row, e) {
  if (!row || !row.thumb) { hideHover(); return; }
  hover.src = row.thumb;
  hover.kind = row.kind || 'IMAGE';
  hover.size = fmtSize(row.size);
  hover.show = true;
  positionHover(e);
}
function onRowMove(e) {
  if (hover.show) positionHover(e);
}
function hideHover() {
  if (hover.show) hover.show = false;
}

// ── 生命周期 / 事件 ─────────────────────────────────────────────────────────
let offState, offBatch, offRemove, offReset;

onMounted(async () => {
  const offs = [];
  window.addEventListener('blur', hideHover);
  offs.push(api.onState((st) => {
    state.value = st;
    if (!state.value.forwarding.on) {
      // keep input editable; if turned off externally clear nothing
    }
  }));
  offs.push(api.onBatch((list) => applyBatch(list)));
  offs.push(api.onRemove((ids) => applyRemove(ids)));
  offs.push(api.onReset(() => resetAll()));
  [offState, offBatch, offRemove, offReset] = offs;
  offPhoneProgress = api.onPhoneProgress((p) => {
    if (!p) return;
    phoneProgress.value = p.text || '';
  });

  try {
    const init = await api.getState();
    if (init) {
      state.value = init.state;
      if (init.state.forwarding && init.state.forwarding.on) {
        forwardInput.value = init.state.forwarding.target || '';
      }
      if (init.state.phone && init.state.phone.serial) phoneSerial.value = init.state.phone.serial;
      if (Array.isArray(init.list) && init.list.length) applyBatch(init.list);
    }
  } catch (e) {
    console.error('init error', e);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('blur', hideHover);
  try { offState && offState(); offBatch && offBatch(); offRemove && offRemove(); offReset && offReset(); } catch (e) { /* ignore */ }
  try { offPhoneProgress && offPhoneProgress(); } catch (e) { /* ignore */ }
});
</script>