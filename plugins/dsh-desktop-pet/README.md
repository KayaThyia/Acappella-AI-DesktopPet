# dsh-desktop-pet

DeepSeek Harness (`dsh`) 官方形态的 Cordis 联动插件，将 DSH 的实时思考链、用户输入内容、工具运行状态和 AI 主动指令接入本地运行的 `DeepSeek_DesktopPet`（默认 `http://127.0.0.1:19820/api/event`）。

## 核心能力
- **思考链 + 用户文本实时情绪同步**：自动监听 `session/event`（`user/message`）与 `agent/assistant-stream`（`reasoning-delta` / `text-delta`），通过桌宠端 `affect` 语义路由引擎实时驱动 DeepSeek 娘的 12 种专属颜艺与互动动作。
- **全自动状态联动**：思考中（头顶小鲸鱼加载环）、写代码/调工具（盯屏专注）、工具报错（破防尖叫）、任务完成（拍手/跳跃庆祝）。
- **向 DSH AI 注册 5 个原生工具**：`pet_say`（语音播报 + 气泡 + 实时口型）、`pet_emote`（指定颜艺）、`pet_react`（5 支动捕舞蹈与互动动作）、`pet_fisheye`（贴脸鱼眼特写）、`pet_affect`（语义情绪同步）。
- **零侵入安全退避**：桌宠未启动时自动进入 5 秒静默冷却，绝不阻塞 DSH 正常使用。
