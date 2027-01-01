# Wallpaper Sync for Edge v0.9.1

`v0.9.1` 在 `v0.1.0` 的基础上加入了实验性的 Bing 搜索页透明主题，同时保留新标签页壁纸同步。

> **已知问题：** Bing 国际版（页面 URL 带 `ensearch=1`）的背景可能不显示。该问题尚未修复，详见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。Bing 国内版和新标签页不受此问题影响。

## 功能

- Edge 新标签页接管，显示当前主屏壁纸。
- 支持图片、GIF、视频壁纸；视频静音循环播放。
- 每 5 秒自动检查一次壁纸切换。
- 新标签页提供时间、日期、Bing 搜索框、壁纸标题。
- 设置面板可关闭自动同步、时钟、搜索框，或暂停视频自动播放。
- 实验性 Bing 搜索页透明主题；设置面板新增「Bing 页面透明主题」开关。
- 本地伴侣通过 native messaging 与扩展通信，只在 `127.0.0.1` 上提供当前壁纸文件。
- 优先从 Wallpaper Engine 的 `config.json` 读取当前选中的主屏壁纸，`getWallpaper` 作为兜底。
- 即使 Wallpaper Engine 没有运行，也会显示配置中最后一次选定的壁纸。

## 权限说明

- 扩展会读取和修改 Bing 搜索结果页以应用主题。
- 为了在页面导航后重新注入内容脚本，本版本声明了 `scripting` 和 `tabs` 权限。`tabs` 在 Chromium 中属于高权限，重新加载时可能显示“读取浏览记录”的提示。
- 扩展代码只按 Bing URL 判断是否注入，不会把标签页 URL 或壁纸上传到远程服务器。
- 媒体仍然只由本机 `127.0.0.1` 提供，本地媒体服务使用随机令牌。

## 安装

1. 下载并解压 `wallpaper-sync-edge-v0.9.1.zip`。
2. 进入解压目录，双击 `install.cmd` 安装本地伴侣。
3. 打开 `edge://extensions`，开启「开发人员模式」。
4. 如果之前加载过旧版扩展，请先移除旧扩展卡片。
5. 点击「加载解压缩的扩展」，选择解压目录中的 `extension` 文件夹。
6. 在 Wallpaper Engine 中选择一张图片、GIF 或视频壁纸，再打开 Edge 新标签页。

本地伴侣不需要管理员权限。

## 文件

- `wallpaper-sync-edge-v0.9.1.zip`：完整发布包。
- `wallpaper-sync-edge-v0.9.1-source.zip`：源码快照（不含编译好的本地伴侣）。
- `SHA256SUMS.txt`：发布包的 SHA-256 校验值。
- `KNOWN_ISSUES.md`：已知问题说明。

## 已知问题与限制

- Bing 国际版页面背景可能不显示；Bing 国内版正常，详见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。
- Bing 页面主题是实验性功能，后台补偿注入方案尚未验证。
- Bing 页面右上角按钮与“相关搜索”等模块的遮挡问题尚未最终确认。
- Edge 原生标签栏、地址栏和浏览器菜单无法通过扩展透明化。
- Scene（`scene.pkg`）和 Web（`index.html`）壁纸暂不支持。
- 只同步主屏，不支持多显示器独立同步。
- 不播放 Wallpaper Engine 的视频音轨。
- 视频能否播放取决于 Edge 支持的容器和编码。
- 本地伴侣可执行文件未做代码签名，Windows 可能会显示 SmartScreen 提示。
- 仅支持 Windows 10/11 和较新的 Chromium 版 Edge。
- 仍需本机安装 Steam 版 Wallpaper Engine 来选择壁纸。

## 验证

已在 Windows 环境中用 Edge 159 验证：

- 图片、GIF、视频壁纸显示。
- 视频静音循环播放和 Range 请求。
- 读取当前 `config.json` 中的视频壁纸。
- 设置面板打开和焦点行为。
- Bing 国内版页面透明主题。

Bing 国际版页面的背景问题已复现并记录在 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

## 扩展 ID

`jmibghkjfkmbhiifcickdoobbjhmiank`

发布包不包含用于扩展签名的私钥。
