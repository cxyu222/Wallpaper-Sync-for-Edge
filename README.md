# Wallpaper Sync for Edge

把 Wallpaper Engine 主屏当前的**图片、GIF、视频**壁纸同步到 Edge 新标签页。

这是一个由两部分组成的 Windows 项目：

- `extension/`：Edge Manifest V3 扩展，接管新标签页。
- `native/`：本地伴侣程序，读取 Wallpaper Engine 主屏壁纸，并只在本机 `127.0.0.1` 向扩展提供当前文件。

> 本项目不是 Wallpaper Engine 或 Microsoft 的官方产品。

## 版本与已知问题

- 当前发布版本为 `v0.9.1`，包含新标签页同步和实验性的 Bing 搜索页透明主题。
- Bing 国际版页面的背景存在未修复问题，详见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。
- `v0.1.0` 发布包不包含 Bing 页面透明主题。
- Edge 原生标签栏、地址栏和浏览器菜单不能通过扩展透明化。

## 功能

- 自动跟随 Wallpaper Engine 当前主屏壁纸。
- 支持图片、GIF、视频（视频静音循环播放）。
- 新标签页提供时间、日期、Bing 搜索框、当前壁纸标题。
- 支持关闭自动同步、显示时钟、显示搜索框、自动播放视频。
- 实验性 Bing 页面透明主题（v0.9.1；Bing 国际版存在已知问题）。
- 每 5 秒检查一次壁纸切换；新标签页隐藏时暂停视频。
- 所有处理都在本机完成，不上传壁纸，不修改 Windows 桌面壁纸。
- 优先读取 Wallpaper Engine 的 `config.json`，读取失败时回退到官方 `getWallpaper` 命令行。

## 支持范围

| 壁纸类型 | 支持情况 |
| --- | --- |
| 图片（JPG/PNG/WebP/BMP/AVIF） | 支持 |
| GIF | 支持 |
| 视频（MP4/WebM/M4V/MOV 中的浏览器可解码编码） | 支持，静音循环播放 |
| Scene（`scene.pkg`） | 暂不支持，会显示提示 |
| Web（`index.html`） | 暂不支持，会显示提示 |

其他约定：

- 只同步主屏，读取 `config.json` 中 `Monitor0` 的当前壁纸。
- 不播放 Wallpaper Engine 的视频音轨。
- 即使 Wallpaper Engine 没有运行，也会显示 `config.json` 中最后一次选定的主屏壁纸。
- 需要 Windows 10/11 和较新的 Chromium 版 Edge。
- 需要本机安装过 Steam 版 Wallpaper Engine。选择和更换壁纸时需要启动它。

## 安装

从本仓库的 **Releases** 页面下载运行时包 `wallpaper-sync-edge-v0.9.1.zip`，解压后得到 `wallpaper-sync-edge-v0.9.1` 文件夹。

> `v0.9.1` 包含实验性的 Bing 页面透明主题；该功能在 Bing 国际版存在未修复问题，见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

### 1. 安装本地伴侣

进入解压后的文件夹，双击 `install.cmd`。

脚本会：

1. 把 `native/WallpaperSyncHost.exe` 复制到 `%LOCALAPPDATA%\WallpaperSync`。
2. 写入本地通信清单。
3. 在当前用户的 Edge 注册表项中登记本地伴侣。
4. 不需要管理员权限。

### 2. 加载 Edge 扩展

1. 打开 Edge，地址栏输入 `edge://extensions`。
2. 打开「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择解压目录中的 `extension` 文件夹。
4. 确认扩展 **Wallpaper Sync · 新标签页** 已启用。

如果之前加载过旧版本，请移除旧扩展卡片，再加载新版本目录中的 `extension` 文件夹。

### 3. 准备壁纸

在 Wallpaper Engine 中应用一张图片、GIF 或视频壁纸，然后打开 Edge 新标签页。

如果当前选中的是 Scene 或 Web 壁纸，会显示不支持提示；换成图片、GIF 或视频即可。

## 使用

打开新标签页后，扩展会自动读取当前壁纸并显示。新标签页包含：

- 时间与日期
- Bing 搜索框
- 右上角「立即同步」和「设置」
- 左下角当前壁纸标题与类型

顶部品牌条会显示当前状态，例如：

- `正在连接本地伴侣`
- `已同步 · 图片 / GIF / 视频`
- `Wallpaper Engine 未运行`
- `当前壁纸类型暂不支持`
- `本地伴侣未连接`

设置面板可以开关：

- 自动同步
- 显示时钟
- 显示搜索框
- 自动播放视频壁纸
- Bing 页面透明主题（v0.9.1）

设置保存在扩展的本地存储中。

### Bing 页面主题（实验性）

在 Bing 搜索页使用 Bing 页面透明主题时，页面会显示当前壁纸并应用半透明样式。该功能包含在 `v0.9.1` 发布包中，目前为实验性功能；Bing 国际版存在已知问题，见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

## 隐私与安全

- 本地媒体服务只监听 `127.0.0.1` 的随机端口。
- 媒体请求必须携带每次启动随机生成的令牌。
- 只提供当前壁纸文件，不提供任意文件读取接口。
- 扩展只允许从 `127.0.0.1` 加载媒体。
- Bing 页面主题会读取和修改 Bing 页面，并声明 `scripting`、`tabs` 权限；`tabs` 在 Chromium 中属于高权限，重新加载时可能显示“读取浏览记录”的提示。扩展代码只使用 Bing URL 判断是否注入，不会将标签页 URL 上传到远程服务器。
- 不上传壁纸，不需要联网账号。
- 壁纸素材版权归各自作者，本项目不包含任何壁纸素材。
- 扩展 ID 固定为 `jmibghkjfkmbhiifcickdoobbjhmiank`。发布包不包含用于扩展签名的私钥。

## 已知限制

- Bing 页面透明主题尚未完成，Bing 国际版（`ensearch=1`）背景可能不显示；详见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。
- Bing 页面主题为实验性功能，包含在 `v0.9.1` 发布包中。
- Bing 页面右上角按钮与“相关搜索”等模块的遮挡问题尚未最终确认修复。
- Edge 原生标签栏、地址栏和浏览器菜单无法通过扩展透明化。
- 不支持 Scene 和 Web 壁纸。
- 只同步主屏，不支持多显示器分别同步。
- 不播放视频音轨。
- 视频需要浏览器支持其容器和编码。优先使用 H.264/MP4 或 VP9/WebM。
- 不做多设备云同步。
- 本地伴侣的 `getWallpaper` 读取方式是兜底方案；部分安装环境下该命令可能返回空输出。
- 手动修改 `extension/manifest.json` 里的 `key` 会改变扩展 ID，需要同步修改 `install.ps1` 中的扩展 ID。

## 常见问题

### 新标签页显示「连接本地伴侣」

本地伴侣没有安装或没有注册成功。重新运行 `install.cmd`，然后回到新标签页点击「重新连接」；仍然不行时重新打开一个标签页。

### 新标签页显示「正在连接本地伴侣」

等待几秒，或点击右上角「立即同步」。也可以在设置面板点击「重新连接本地伴侣」。

### 新标签页显示「当前壁纸类型暂不支持」

当前选中的是 Scene 或 Web 壁纸。在 Wallpaper Engine 中换成图片、GIF 或视频。

### 新标签页显示「还没有设置壁纸」

在 Wallpaper Engine 中应用一张图片、GIF 或视频壁纸。

### 视频无法播放

尝试其他视频编码或格式。

### Bing 切到国际版后没有壁纸背景

这是已知问题。当前请使用 Bing 国内版或新标签页；刷新国际版页面有时能恢复，但不保证。详情见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

### 查看日志

- 本地伴侣日志：`%LOCALAPPDATA%\WallpaperSync\host.log`
- 扩展调试：在 `edge://extensions` 中打开 Wallpaper Sync 的「检查视图」，查看新标签页控制台。

## 从源码构建

需要 Windows 和 .NET Framework 4.x（Windows 10/11 通常已经包含）。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
```

重新安装本地伴侣：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

## 卸载

运行 `uninstall.cmd`，它会删除：

- `%LOCALAPPDATA%\WallpaperSync`
- 当前用户的 Edge 本地通信注册表项
- 正在运行的 `WallpaperSyncHost.exe`

然后打开 `edge://extensions`，移除 **Wallpaper Sync · 新标签页** 扩展。卸载脚本不会删除扩展文件夹本身。

## 版本

当前发布版本：`0.9.1`。Bing 页面透明主题为实验性功能，仍存在 [KNOWN_ISSUES.md](KNOWN_ISSUES.md) 中记录的问题。

- 扩展版本号在 `extension/manifest.json` 中。
- 本地伴侣可执行文件不带单独版本号。
- 发布前请确保扩展版本号、Git 标签和 Release 标题三者一致。

## 发布

发布步骤和资源说明见 [RELEASING.md](RELEASING.md)。  
变更记录见 [CHANGELOG.md](CHANGELOG.md)。  
已知问题见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

## 许可

本仓库目前没有指定开源许可证。除非作者另行说明，代码版权归作者所有。
