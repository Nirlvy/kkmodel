# 雾灯角色工作室 · MistlightStudio

在浏览器或 Windows 桌面离线编辑 Koikatu / Koikatu Sunshine（KK / KKS）角色。可以新建角色、捏脸换装、摆姿拍卡，也可以亲自操作角色，在雾灯海湾小岛漫步。

## 快速开始

| 方式 | 怎么打开 | 包含功能 |
| --- | --- | --- |
| 单文件版 | 从 GitHub Releases 单独下载 `雾灯角色工作室.html`，用支持 WebGL 2 的 Chrome 或 Edge 打开。 | 离线运行，无需安装。内置基础角色卡、210 个 KKS 原版姿势、288 个 PoseWear 3D 姿势、捏脸体型与 4 套 WebGL 2 风格。 |
| Windows 完整版（推荐） | 从 GitHub Releases 下载 `雾灯工作室_Windows_x64.zip`，完整解压后双击 `MistlightStudio/雾灯工作室.exe`。 | 自带 1,917 项 KKS 原版部件，支持连接本机 `abdata` 与导入 ZIPMOD。需要 Windows 10/11 x64 和 WebView2 Runtime。 |

[打开仓库中的单文件版](MistlightStudio/雾灯角色工作室.html) · [GitHub Releases](https://github.com/Nirlvy/kkmodel/releases)

## 功能操作

- **角色库与导入**　默认角色为 KKS 晚霞。打开「角色库」切换 KK 青瓷、从 KKS 女／男模板新建角色，或扫描游戏角色文件夹。也可以导入人物卡 PNG 与服装卡 PNG。
- **造型与体型**　在「造型·换装」选择衣服、发型和配件。可调整 44 项体型与 52 项面部参数。「自动」会随编辑部位切换衣着，也可手动选择「着衣」「半脱」「全脱」。
- **姿势与对照**　在「动作」中搜索 210 个 KKS 原版姿势和 288 个 PoseWear 姿势。用「拖动手脚 IK」微调四肢，打开双角色对照并为 A／B 分别选姿势。第二槽初次打开载入 KK 青瓷。
- **渲染与截图**　在「渲染」切换 KKS、柔和次表面、油润半写实或通透插画风格，调整光照和描边。背景支持无边际海滩、纯色影棚和透明底。「透明底截图」可保存 2× 的透明 PNG。
- **操作人物 · 雾灯海湾小岛**　退出双角色对照后，点击顶栏「操作人物」。用 `WASD` 或方向键移动，按住 `Shift` 奔跑，`空格` 跳跃，鼠标拖拽调整镜头，`R` 重置位置，`Esc` 退出。右上角显示 2D 雷达小地图与坐标。退出时恢复漫步前的编辑姿势与镜头。
- **拍卡与保存**　可拍摄并保存 KKS 人物卡 PNG 和服装卡 PNG。用 `.mistpack` 保存角色、素材和姿势以便继续编辑，或导出带嵌入贴图的当前姿势 GLB。

## 原生渲染插件

**GitHub Release 默认不包含实验性原生 OpenGL 4.6 插件。当前原生渲染效果不佳，请直接使用内置的 4 套 WebGL 2 风格。** 仓库的 `MistlightStudio/plugins/native_gl/` 保留实验性源码。

## 从源码重建

方案 B 将 `MistlightStudio/原生资源/*.mistassets` 作为本地构建输入。重建 HTML 需要 `原生资源/人物部件.mistassets`，打包 Windows 还需要两份全量索引包。已有文件可直接使用，也可从完整 Windows 包的 `app/banks/` 复制三份资源到 `MistlightStudio/原生资源/`。

在工作区根目录运行以下命令。准备齐项目的离线 `vendor/` 工具与 `runtime/python.exe` 后，脚本会校验依赖、用随附的 Node.js 与 esbuild 重建 HTML，并生成 ZIP。

```powershell
.\MistlightStudio\runtime\python.exe .\MistlightStudio\windows\build_release.py
```

产物位于 `MistlightStudio/雾灯角色工作室.html` 与 `MistlightStudio/dist/雾灯工作室_Windows_x64.zip`。已有最新 HTML 时可加 `--reuse-html` 直接打包。

## 常见问题

- **换装有缺件**　桌面版可用「导入素材」选择游戏目录或 ZIPMOD，再匹配当前卡。浏览器版可加载已经转换好的 `.mistassets`。
- **「操作人物」不可用**　先关闭双角色对照，再选择工作室内可摆姿的角色。
- **Windows 无法启动**　确认 EXE、`app`、`runtime` 完整解压在同一目录。运行「Windows自检.cmd」，启动日志位于 `%LOCALAPPDATA%\MistlightAtelier\startup.log`。

更多构建、文件位置和验收入口见[交接文档](MistlightStudio/交接文档.md)。
