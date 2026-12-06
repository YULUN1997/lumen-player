# Lumen：Emby 网页播放器

一个适用于 Emby 服务器的网页播放器（PWA），针对 iPhone、iPad、Mac 做了适配。可以添加到主屏幕或程序坞，像 App 一样全屏使用。

> Lumen 是独立的第三方客户端，通过 Emby 的公开 REST API 工作，与 Emby 官方没有关联。“Emby”是其所有者的商标。

## 功能

**浏览**
- 首页：精选大图、继续观看、接下来要看的剧集、各媒体库最新内容
- 媒体库：网格展示、无限滚动、排序（名称 / 添加日期 / 上映日期 / 评分 / 时长 / 随机）、筛选（未看 / 已看 / 收藏）；返回时恢复列表和滚动位置
- 详情页：背景图、Logo、评分、分辨率 / HDR / 编码标签、简介、演职人员、相似推荐；剧集按季切换并列出每集；合集与文件夹浏览
- 标记已看 / 收藏、搜索（影视和人物）、人物作品页、收藏页

**播放**
- **MKV 本地转封装（不需要服务器转码）**：在浏览器里把 MKV 换成 MP4 外壳，再交给系统解码器播放，音视频数据原样保留。服务器只按字节范围发送原始文件，不占 CPU，也不需要 Emby 的转码功能。支持 HEVC / 杜比视界（Profile 5、8）/ H.264，EAC3（含 Atmos）/ AC3 / AAC，可以自由切换音轨、任意跳转。设置里的“本地转封装 MKV”可以关闭
- **DTS / DTS-HD MA / TrueHD（含 Atmos）音轨在浏览器里实时转码**：解码后重新编码为 AAC 5.1（448 kbps），在后台线程（Web Worker）中运行，不占用页面主线程；服务器仍然只发送原始文件。DTS-HD MA 解码其 5.1 核心，7.1 折叠为 5.1
- **高码率优化**：用 4 个连接并行分段下载（单个连接速度受限时明显提速，iPhone 用 3 个）；预读量按设备内存决定（Mac 约 500 MB、iPad 250 MB、iPhone 150 MB），浏览器缓冲区满时自动收紧，已播放部分按码率少留；暂停时继续缓冲；缓冲耗尽时先攒几秒再继续，避免连续的小卡顿。播放信息（按 I）里能看到实际下载速度、片源码率、卡顿次数
- 如果所选音轨在本设备无法解码，会自动换成能播放的音轨并提示
- **MKV 服务器转封装**：根据设备真实解码能力生成 DeviceProfile。Emby 会尽量只换封装（MKV→HLS，视频原样复制、画质无损）；DTS / TrueHD 这类浏览器不支持的音轨只转码音频
- Safari / iOS 用原生 HLS，可硬解 HEVC，支持 AC3/EAC3（杜比）直通；其他浏览器按需加载 hls.js
- **自动降级重试**：播放失败时，依次改用服务器转封装、关闭 HEVC 直通、强制转码，自动重试；25 秒内没有画面也按失败处理，不会无限转圈
- **字幕**
  - ASS/SSA 特效字幕在前端渲染（移动、淡入淡出、颜色等），中文使用系统字体，不需要额外字体文件
  - SRT/VTT 在前端绘制，字号和背景可调
  - **内嵌字幕网页端显示**：本地转封装时，MKV 里的所有字幕轨（PGS 图形字幕、SRT、ASS/SSA、WebVTT，包括 zlib 压缩的）随视频一起读出，在网页里显示。切换或开关字幕不会重新加载视频，也不需要服务器提取或烧录。跳转、续播时按索引只读取当时正在显示的那条字幕
  - 其他情况（服务器转码播放、DVD 字幕）仍交给服务器处理
- 切换音轨、字幕、版本、画质（码率）和播放速度
- 续播（服务器记录进度）、跳过片头（Emby 片头标记）、片尾自动弹出下一集倒计时
- 进度条缩略图（Emby BIF）、章节标记、“几点结束”提示
- 播放进度上报（开始 / 每 10 秒 / 暂停 / 停止），退出时通知服务器停止转码
- 全屏、画中画、AirPlay、锁屏和控制中心控制（Media Session）
- 键盘快捷键（Mac）：空格 / K 播放暂停，← → 快退快进，↑ ↓ 音量，F 全屏，M 静音，C 字幕，N 下一集，I 播放信息，Esc 返回
- 触屏手势：单击显示或隐藏控件，双击左侧 / 右侧快退 / 快进

**界面与适配**
- iPhone 用底部标签栏，iPad 竖屏也用标签栏，iPad 横屏和 Mac 用侧边栏；适配刘海和安全区，横屏手机使用紧凑的播放控件
- 中文 / English 界面，设置页列出本设备的解码能力
- PWA：离线缓存应用外壳；首屏 JS 约 80 KB（gzip），播放器按需加载，iOS 上不会下载 hls.js

## 快速开始（开发）

```bash
npm install
npm run dev        # http://localhost:5173
```

不连真实服务器也能开发和测试：仓库自带一个模拟 Emby 服务器（需要 ffmpeg 生成测试视频）。

```bash
./mock/generate.sh  # 生成测试媒体（MKV/HEVC/多音轨/ASS 字幕/剧集/BIF 缩略图）
npm run mock        # http://localhost:8096，账号 demo / demo
```

## 构建

```bash
npm run build      # 输出到 dist/，纯静态文件，可放在任意子路径下
```

## 部署

### 方式一：Docker + 反向代理（推荐）

由同一个 nginx 托管本应用，并把 `/emby/` 转发给 Emby。浏览器只访问一个域名，没有跨域和 HTTPS 混合内容问题。

```bash
# 修改 docker-compose.yml 中的 EMBY_UPSTREAM 为你的 Emby 地址
docker compose up -d --build
```

然后访问 `http://服务器IP:8080`，登录页会自动填入当前地址。外网使用时，在前面加一层 HTTPS（Caddy、nginx、群晖反向代理等都可以）。

### 方式二：静态托管

把 `dist/` 放到任意静态服务器（nginx、Caddy、群晖 Web Station、Cloudflare Pages 等），登录时填写 Emby 地址。需要注意：

- **HTTPS 页面不能访问 HTTP 的 Emby**：浏览器会拦截这种混合内容请求。所以要么给 Emby 配上 HTTPS，要么用 HTTP 打开本应用（局域网可行）。
- Emby 默认允许跨域访问，一般不需要额外配置。

### 方式三：单个 HTML 文件

```bash
npm run build:single   # 输出 dist-single/lumen.html
```

所有代码、样式、图标都在这一个文件里（约 900 KB，gzip 后约 370 KB），不依赖任何其他文件：
- 放到任意网站（NAS 的 Web 目录、对象存储、GitHub Pages 等）就能用
- 在电脑上双击直接用浏览器打开也能用

和方式一、二的区别：
- 没有 Service Worker，不能离线打开
- 想修改默认服务器地址，需要编辑文件开头的 `window.LUMEN_CONFIG`
- iPad / iPhone 上不能从“文件” App 直接打开本地 HTML（只会预览，不会运行），需要放到网站上用 Safari 访问

### 部署配置

修改 `dist/config.js` 后无需重新构建：

```js
window.LUMEN_CONFIG = {
  defaultServer: '',            // '' 由用户输入；'same-origin' 用当前站点地址；或固定为 'https://media.example.com'
};
```

## 在 iPad / iPhone / Mac 上安装

- **iPad / iPhone**：用 Safari 打开，点“分享”，选“添加到主屏幕”
- **Mac**：Safari 选“文件 → 添加到程序坞”，或点 Chrome 地址栏里的安装图标

## 在 iPhone / iPad 上使用

iPhone / iPad 不能像 Mac 那样直接打开本地的 `lumen.html`：从“文件”App、微信、邮件等打开的网页文件只是预览，系统不允许它联网，会一直提示连不上服务器。需要把它放到网页服务器上，再用 Safari 打开网址。最简单的是放进 **Emby 自带的网页目录**：

1. 在 Emby 服务器上找到 `dashboard-ui` 文件夹（里面有 `index.html`、`modules` 等），把 `lumen.html` 复制进去。常见位置：
   - Windows：`%AppData%\Emby-Server\system\dashboard-ui`
   - Linux（deb / rpm）：`/opt/emby-server/system/dashboard-ui`
   - 群晖：`/var/packages/EmbyServer/target/system/dashboard-ui`
   - Docker：容器内的 `/app/emby/system/dashboard-ui`
   
   不同版本位置可能不同，以实际找到的 `dashboard-ui` 为准。
2. 在 iPhone 的 Safari 里打开 `http://服务器IP:8096/web/lumen.html`，服务器地址会自动填好。
3. 点分享 →“添加到主屏幕”，之后就像 App 一样使用。

Emby 升级时可能会清空这个目录，升级后重新复制一次即可。也可以用上面的 Docker / 静态托管方式部署。注意：如果网页是 `https://` 地址（例如 GitHub Pages），Emby 也必须是 `https://`，否则浏览器会拦截。

## 平台说明

| | iPhone | iPad | Mac Safari | Mac Chrome |
|---|---|---|---|---|
| MKV 本地转封装 | ✅（iOS 17.1+） | ✅（iPadOS 17.1+） | ✅ | ✅ |
| HEVC | ✅ | ✅ | ✅ | ✅（需要硬件支持） |
| 杜比视界 | ✅ | ✅ | ✅ | Profile 8 按 HDR10 播放；Profile 5 不支持 |
| AC3 / EAC3（杜比） | ✅ | ✅ | ✅ | ❌ 浏览器不能解码，需要服务器转码或换音轨 |
| DTS / TrueHD | ✅ 浏览器内转码为 AAC 5.1 | ✅ 同左 | ✅ 同左 | ✅ 同左 |
| ASS 特效字幕 | ✅（原生全屏时降级为纯文本） | ✅ | ✅ | ✅ |
| 全屏 | 系统播放器全屏 | 页面全屏 | 页面全屏 | 页面全屏 |

- iPhone 不支持网页元素全屏。点全屏会进入系统播放器，这时字幕用系统样式显示纯文本。在“添加到主屏幕”的独立模式下横屏播放，本身就接近全屏，ASS 特效完整显示。
- **服务器不能转码时**：MKV 用本地转封装播放。Mac 上请用 Safari（能解码杜比音轨）；Chrome 无法解码 AC3/EAC3，只能换成 AAC 等音轨。DTS / TrueHD 音轨由播放器自带的解码器转码为 AAC 播放（会占用一些 CPU，iPhone 上较明显）
- 本地转封装要求 Emby 允许直接下载原始文件（`/Videos/{id}/stream.mkv?Static=true`，默认允许）
- 视频编码（HEVC/H.264）能否直通由浏览器决定；不能直通时由 Emby 转码，会占用服务器 CPU/GPU（Emby 的硬件转码需要 Premiere）。

## 项目结构

```
src/
  api/          Emby API 客户端与类型
  player/       播放器：DeviceProfile、串流引擎、字幕、BIF、控件
  player/mkv/   MKV 解析（EBML）、fMP4 封装、MSE 本地转封装
  player/audio/ DTS / TrueHD → AAC 转码（WebAssembly + Web Worker）
wasm/           转码器的 C 源码和编译脚本（FFmpeg 子集）
  pages/        登录、首页、媒体库、详情、搜索、收藏、设置
  components/   卡片、布局、弹出面板、图标
  lib/          存储、国际化、平台检测、格式化
public/         PWA 清单、Service Worker、图标、config.js
deploy/         nginx 配置模板
mock/           模拟 Emby 服务器（仅开发测试）
```

## 音频转码器（WebAssembly）

`src/player/audio/audiotc.wasm` 由 `wasm/audiotc.c` 和 FFmpeg n7.1 的一个子集（dca / truehd / mlp 解码器、aac 编码器）编译而成，已经随源码提供，平时不需要重新编译。重新编译：

```bash
git clone --depth 1 -b n7.1 https://git.ffmpeg.org/ffmpeg.git ~/build/ffmpeg
FFMPEG_DIR=~/build/ffmpeg ./wasm/configure-ffmpeg.sh
make -C ~/build/ffmpeg -j8 libavcodec/libavcodec.a libavutil/libavutil.a
FFMPEG_DIR=~/build/ffmpeg ./wasm/build.sh
```

需要 clang 18、lld、wasi-libc 和 wasm32 的 compiler-rt（Debian/Ubuntu：`clang lld wasi-libc libclang-rt-18-dev-wasm32`）。

**许可**：转码器包含 FFmpeg 代码，FFmpeg 以 LGPL 2.1 或更高版本授权（本构建未启用任何 GPL 组件）。FFmpeg 源码见 https://ffmpeg.org ，编译配置见 `wasm/configure-ffmpeg.sh`，可以按上面的步骤用修改过的 FFmpeg 重新编译并替换 `audiotc.wasm`。

## 许可证

MIT（见 LICENSE）。`src/player/audio/audiotc.wasm` 包含 FFmpeg 代码，按 LGPL 2.1 或更高版本授权。
