# Acappella-AI-DesktopPet · 阿卡贝拉 3D AI 桌面伙伴

<p align="center">
  <img src="public/app-icon.png" width="128" height="128" alt="Acappella Icon">
</p>

**Acappella（阿卡贝拉）** 是一个基于 Electron + Three.js + `@pixiv/three-vrm` 打造的开源 **通用 3D AI 桌面伙伴与多 Agent 舞台**，支持任意 VRM 角色包、任意 OpenAI 兼容大模型与语音引擎，已原生深度联动 **DeepSeek Harness（DSH）**，未来持续拓展更多 AI 工具与模型生态。

---

## 核心特性

- **全屏透明桌面舞台 & 全屏幕比例自适应**：自动适配 1080p / 2K / 4K 与 100%–200% Windows DPI 缩放，支持滚轮缩放（最低 `0.32×`）、拖拽回弹、记忆上次尺寸/位置/站姿、双击半身锁底盯屏、5 支动捕舞蹈、5 种自由走动步态、12 种二次元颜艺与贴脸圆形鱼眼特写。
- **轻量化渲染与日常节能**：自适应 30/60 帧与节能 / 均衡 / 高画质三档切换、纯数学骨骼胶囊碰撞（无 `gl.readPixels` 管线阻塞）、加载时贴图显存瘦身、托盘一键游戏暂停（0% 渲染占用）。
- **零门槛可拖动设置窗 + 多套 API 方案库**：设置窗口可自由拖动且窗口外完全点击穿透（方便随时切浏览器复制 API Key）；AI 对话与语音引擎均支持保存多套 API 方案一键秒切。
- **情绪 + 语速联动的语音口型同步**：原生支持 **MiniMax T2A v2**（随桌宠表情与陪看节奏自动切换情绪和语速）、硅基流动 CosyVoice2、Fish Audio、OpenAI 兼容接口、本地 GPT-SoVITS / CosyVoice 及系统 TTS；点击气泡或胶囊按钮可一键闭嘴/静音。
- **DeepSeek Harness（DSH）双向原生插件（[plugins/dsh-desktop-pet](plugins/dsh-desktop-pet)）**：
  - 实时显示 DeepSeek 账户余额、低余额（默认 `< ¥5`）鱼眼流泪续费提醒，以及「DSH 正常消耗 vs 桌宠额外消耗 vs TTS 字数」独立分账。
  - 5 个可单独开关的 AI 原生工具：`pet_say`、`pet_emote`、`pet_react`、`pet_fisheye`、`pet_look_screen`（关闭的工具不占模型上下文）；支持「精简口语版（≤45 字）」与「全量对话转发（0 额外 Token）」互斥开关。
  - **快捷输入框直连 DSH**：`Alt+Space` 对话栏可一键切换直连 DSH 账号与角色梗库，无需切回 DSH 窗口。
  - **四档全自主闲聊 & D 档影院自适应陪看**：本地 1–2 秒极轻量切镜检测（0 Token）+ 窗口截屏自排除防误触 + 黑场过滤 + 动态 `1 / 2 / 4` 宫格关键帧 + 前台窗口标题感知 + **10 类视频风格识别与去公式化校验** + 自动缩角半身盯屏 + 语音绝不打断锁 + 临时截图用完即删零硬盘残留。
  - **角色与梗记忆库**：支持陪看顺路自动收集（即刻生效、随时增删改）、手动管理、以及上传参考图自动提炼文字识别特征入库。

---

## 快速开始（Windows）

### 1. 安装依赖并编译

在项目根目录打开 PowerShell（使用 `npm.cmd` 可避开 PowerShell 脚本策略拦截）：

```powershell
npm.cmd install
npm.cmd run build
npm.cmd start
```

### 2. 创建无黑框桌面快捷方式（推荐）

运行一次即可在桌面生成「阿卡贝拉」快捷方式，以后双击直接静默启动，不弹黑框；也可在系统托盘右键菜单勾选「开机自动启动桌宠」：

```powershell
npm.cmd run shortcut
```

### 3. 一键接入 DeepSeek Harness（可选）

如果你已安装 DeepSeek Harness，执行一键安装脚本会自动建立插件软链并注册到默认 profile：

```powershell
npm.cmd run install:dsh
```

随后**彻底退出并重启 DeepSeek Harness**（托盘右键退出再重开），再启动桌宠即可在几秒内自动握手，悬浮胶囊会出现实时余额徽章与「🎬 陪看」快捷按钮。

---

## 隐私与开源打包

- **系统级 API 密钥加密**：所有填写的 AI / 语音 / ASR 密钥以及多套方案库密钥在落盘 `%APPDATA%\acappella-ai-desktop-pet\settings.json` 时，均通过 Electron 原生 `safeStorage`（Windows DPAPI / macOS Keychain / Linux 密钥环）加密为 `enc:v1:...` 密文，绝不以明文落盘，也不写入项目源码目录。
- DSH 插件的运行状态、余额缓存、用量统计与个人角色梗库（`runtime-config.json`、`usage.json`、`knowledge-base.json`、`.status.json`）均已加入 `.gitignore`。
- 如需打包分享给他人，运行纯净打包脚本（会自动剔除所有运行期个人文件并执行密钥/路径隐私扫描）：

```powershell
npm.cmd run release:clean
```

输出纯净压缩包：`release/Acappella-AI-DesktopPet-clean.zip`。

---

## 更换角色与自定义动作

- **更换 VRM 角色**：在 `characters/` 下新建子目录，放入 `VRM 1.0` 模型和 `character.json`（格式参考 [characters/deepseek-maid/character.json](characters/deepseek-maid/character.json)）。
- **导入 MMD 动作**：把 `.vmd` / `.vpd` 文件直接拖到桌宠身上即可预览，或通过托盘「动作库 → 导入 VMD / VPD」加入常驻动作库。

## 致谢与版权声明

- **角色原设出处**：内置示例角色 DeepSeek 娘（鲸鱼娘）的角色立绘与设定出自原作者 **@ZipZipPipe**，在此特别致谢。
- **多模态陪看参考**：本项目的实时桌面感知与屏幕陪看思路借鉴参考了 GitHub 开源项目 **Sense Now**（作者 **@canyueY**），特此感谢。
- **开源动捕数据集**：内置漫步、互动与多套舞蹈动作使用 **Bandai Namco Research Motion Dataset**（万代南梦宫研究开源动捕数据集，详见 [public/vrma/THIRD_PARTY_LICENSES.md](public/vrma/THIRD_PARTY_LICENSES.md)）。
- **肖像鱼眼透视参考**：贴脸鱼眼镜头轨迹与径向投影逻辑参考自开源「通用肖像透视插件」（GPL-3.0-or-later）。
- **开源基础组件与生态**：感谢 Three.js、`@pixiv/three-vrm`、`@pixiv/three-vrm-animation`、Electron 与 DeepSeek Harness（DSH）生态。

## 开源协议

- **程序源代码**：基于 **GPL-3.0-or-later** 协议开源（详见 [LICENSE](LICENSE)）。
- **内置示例 3D 角色资产**（`characters/deepseek-maid/`）：为基于 `@ZipZipPipe` 角色原设制作的二次创作示例模型，仅限个人非商用体验与学习交流使用，请勿用于商业用途或二次转售。
