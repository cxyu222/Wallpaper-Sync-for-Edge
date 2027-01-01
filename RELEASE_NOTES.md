# Wallpaper Sync for Edge v0.1.0

首个公开版本：把 Wallpaper Engine 主屏的图片、GIF 或视频壁纸同步到 Edge 新标签页。

## 功能

- Edge 新标签页接管，显示当前主屏壁纸。
- 支持图片、GIF、视频壁纸；视频静音循环播放。
- 每 5 秒自动检查一次壁纸切换。
- 新标签页提供时间、日期、Bing 搜索框、壁纸标题。
- 设置面板可关闭自动同步、时钟、搜索框，或暂停视频自动播放。
- 本地伴侣通过 native messaging 与扩展通信，只在 `127.0.0.1` 上提供当前壁纸文件。
- 优先从 Wallpaper Engine 的 `config.json` 读取当前选中的主屏壁纸，`getWallpaper` 作为兜底。
- 即使 Wallpaper Engine 没有运行，也会显示配置中最后一次选定的壁纸。

## 安装

1. 下载并解压 `wallpaper-sync-edge-v0.1.0.zip`。
2. 进入解压目录，双击 `install.cmd` 安装本地伴侣。
3. 打开 `edge://extensions`，开启「开发人员模式」。
4. 点击「加载解压缩的扩展」，选择解压目录中的 `extension` 文件夹。
5. 在 Wallpaper Engine 中选择一张图片、GIF 或视频壁纸，再打开 Edge 新标签页。

本地伴侣不需要管理员权限。扩展会请求在本机 `127.0.0.1` 上读取媒体，用于加载当前壁纸。

## 文件

- `wallpaper-sync-edge-v0.1.0.zip`：完整发布包。
- `wallpaper-sync-edge-v0.1.0-source.zip`：源码快照（不含编译好的本地伴侣）。
- `SHA256SUMS.txt`：发布包的 SHA-256 校验值。

## 已知限制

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

## 扩展 ID

`jmibghkjfkmbhiifcickdoobbjhmiank`

发布包不包含用于扩展签名的私钥。
