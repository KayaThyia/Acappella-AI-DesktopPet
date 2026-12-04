# DeepSeek 桌宠本地 Bridge 协议 v1

DeepSeek Harness、AGY Hooks 或 MCP 服务进程可使用此接口，把工具运行状态、台词、表情和动作送到正在运行的桌宠。默认地址为 `127.0.0.1:19820`。在桌宠设置中可以关闭服务或更换端口，保存后生效。

## 发现与状态

```powershell
Invoke-RestMethod 'http://127.0.0.1:19820/api/health'
```

```json
{"ok":true,"protocolVersion":1,"state":"idle","character":"deepseek-maid","ready":true}
```

`character` 为当前已加载的角色包目录名，首次加载前可以为 `null`。`state` 和 `ready` 由渲染器回报。插件应等到 `ready` 为 `true` 后再发送指令。角色加载或重载期间，递交事件可能返回 503。

## HTTP

`POST /api/event` 接收 UTF-8 的 `application/json`。一次请求发送一条事件。成功时 HTTP 200 表示主进程已向渲染器递交，例如 `{"ok":true,"type":"state"}`。随后轮询 health 可以确认角色已切换状态。UTF-8 台词可通过 PowerShell 以字节数组发送。

```powershell
$uri = 'http://127.0.0.1:19820/api/event'
$payload = @{type='say'; text='编译完成啦！'; emotion='happy'; speak=$true} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri $uri -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($payload))
```

| 事件 | JSON 示例 | 参数 |
| --- | --- | --- |
| 状态 | `{"type":"state","state":"thinking"}` | `idle` 恢复待机，`thinking` 显示思考环，`coding` 进入专注，`success` 或 `error` 显示结果反应 |
| 表情 | `{"type":"expression","name":"expr_04_star_eyes","weight":0.9,"durationMs":3000}` | 角色清单中的预设或自定义名称。权重可选，范围 0–1 |
| 台词 | `{"type":"say","text":"任务完成！","emotion":"happy","speak":true}` | 文本最多 4096 字符。情绪和朗读开关可选，音频使用桌宠选定的 TTS |
| 鱼眼 | `{"type":"fisheye","durationMs":2600,"side":"left"}` | 两项参数均可省略，side 可选 left 或 right，时长为特写停留毫秒数 |
| 动作 | `{"type":"motion","file":"wavefile_v2.vmd"}` | 已放入 `motions/` 的 VMD 或 VPD 文件名。本例需要先导入该动作 |
| 舞蹈/互动 | `{"type":"reaction","clip":"bandai-dance-idol"}` | 触发内置动捕舞蹈或互动动作（如 `mv-spin-dance`、`bandai-dance`、`bandai-dance-idol`、`cheer`、`blush`、`clapping`、`jump`） |
| 语义情绪 | `{"type":"affect","source":"reasoning","text":"破案了！原来是因为缓存没清"}` | 根据用户输入（`user`）、思考链（`reasoning`）或回复（`assistant`）自动匹配最贴合的 12 种颜艺表情与反应动作，内置防抖冷却避免流式思考闪烁 |

时长的协议范围为 0–600000 毫秒。JSON 超过 32 KiB 返回 413。400 表示数据或事件类型无效，404 表示动作或路由不存在，415 表示请求类型错误，503 表示桌宠暂未就绪。错误的 JSON 文本会获得可读的 `error` 消息。

## WebSocket

连接 `ws://127.0.0.1:19820/api/event` 或 `ws://127.0.0.1:19820/`。每个文本帧承载一条相同结构的 JSON。同一连接按接收顺序处理，回复带 `status`，200 表示已递交。将下面示例保存成项目根目录的 .cjs 文件，用 Node.js 运行即可使用项目已安装的 `ws` 包。

```js
const { WebSocket } = require('ws');
const socket = new WebSocket('ws://127.0.0.1:19820/api/event');
socket.once('open', () => {
  socket.send(JSON.stringify({ type: 'state', state: 'coding' }));
});
socket.once('message', data => {
  console.log(JSON.parse(data.toString()));
  socket.close();
});
socket.on('error', error => console.error(error.message));
```

## 接入边界

服务仅绑定 IPv4 回环地址，并校验 Host。来自网页的 Origin 请求返回 403，插件应从自己的本机后端发起请求。当前信任边界是本机进程，能访问该端口的本机程序均可发送上述指令。协议只公开角色名、就绪标志和状态。Provider 密钥、截屏和设置均没有公开路由。截屏由桌宠的看屏按钮或托盘菜单触发。

磁盘动作文件名必须是库中的单文件名，路径分隔符、盘符和目录跳转均会被拒绝。Bridge 接收器只解析约定的事件和字段。语音和视图的具体效果取决于当前角色支持的表情、所选 Provider 与设置。
