# AI Image Studio

本机运行的图片、视频和语音工作台。Express 从同一个端口提供 React 页面、API 和实时语音连接。浏览器里的图片工具可以独立使用。本机声音克隆和克隆配音在本地运行。使用网关模型时会将相应输入发往配置的网关，可能产生费用。

## 本地启动

需要 Node.js 22.13 或更高版本（与前端 PDF 依赖一致）。首次安装或依赖发生变化时，在项目根目录执行：

```bash
npm ci
npm run frontend:install
```

日常只需运行 `npm start`，然后打开 `http://localhost:3001`（已设置 `PORT` 时以启动日志为准）。启动时自动重新构建前端，不需要数据库、容器或另一个开发服务器。只监听 `127.0.0.1`，不接受其他网站的跨域请求。

**建议一直用同一个浏览器、主机名和端口**。例如 `localhost` 和 `127.0.0.1` 的图片生成历史和视频列表互不相通。模型缓存、视频任务和成片在项目的 `.cache/`、`output/`，不要当成构建产物清理。

开发前端时可另开终端运行 `npm run dev --prefix frontend` 监听变化，构建完成后刷新原页面即可。修改后端或 `.env` 后请重启。

## 功能

顶部导航提供图片生成（`/` 或 `/generator`）、图片工具（`/tools`）、图片编辑（`/editor`）、视频生成（`/video`）和语音工作台（`/audio`）。

选择模型后，操作区会显示当前型号、适用场景和特点。视频参数取自工作台支持的配置，提示词优化和再生成分别标出各自调用的辅助模型。证件照沿用图片生成页的模型。新图片的本地历史会记录实际使用的型号，恢复历史不会改动下一次提交的模型。旧记录缺少型号时会提示未记录。

- 文生图与参考图编辑，支持 PNG、JPG、WebP 参考图和 SSE 流式预览
- 基于当前生成结果追加提示词继续修改
- 证件照制作：上传正面人像后可选一寸、小一寸或二寸以及蓝、白、红底；通过图片编辑服务换底，再在浏览器导出标准像素 PNG
- 最终图下载、复制，并可直接送入透明 PNG、去边框、压缩、图片转 PDF
- 本地生成历史：浏览器 IndexedDB 保存最近 12 条结果，支持恢复和删除
- 浏览器本地工具：智能去边框、透明 PNG、图片压缩、PDF 转图片、图片转 PDF
- 最终图、参考图和工具结果支持放大、缩小、90° 旋转和拖动查看

## 图片编辑 `/editor`

顶部「图片编辑」进入独立编辑器，支持：

- 导入 PNG、JPG、WebP（单张 20MB，最大边长 8192px、总像素不超过 16,777,216）
- 涂抹旧文字，用 LaMa 在本机修复背景；仅合成涂抹区域，区域外保留原图
- 对纯色背景取色覆盖；涂抹后也可擦为透明
- 添加可继续编辑的文字，调整字体、字号、颜色、字重、字距、对齐，以及移动、缩放、旋转
- 一键抠图（U²-Net 轻量模型），保留新增图层
- 插入多张图片作为独立图层，可移动、缩放、旋转、删除；关闭当前图片后返回导入界面
- 框选区域、填写要求并选择服务端模型，调用已有局部修改接口；以当前可见画面为输入，返回后仅覆盖选区，结果保留为独立图层，可撤销、重做或删除
- 撤销、重做、恢复原图，按原图尺寸导出透明 PNG（不含涂抹标记）

本地擦字、抠图、覆盖和图层编辑不调用付费图片接口，也不需要 `OPENAI_API_KEY`；其中模型推理在浏览器 Worker 中执行，不上传用户图片。**模型局部修改使用已配置的图片 API，会上传当前画面与选区蒙版，费用取决于上游服务商**，模型清单从 `/api/models?type=image` 获取。生成期间可取消；模型返回分辨率不同会按整图坐标适配后合成，包含填充边距的坐标换算；请求失败时保留当前图片和选区，选区外由本地合成保留。字体使用本机字体；成品图旧文字需先擦除，不能自动恢复成原来的文字图层。复杂背景建议分小块擦除，抠图边缘需要检查。

首次使用相应功能时，服务器会下载并校验固定的开源 ONNX 模型，缓存到 `.cache/editor-models/`（抠图约 4.6MB，擦字约 36.9MB）；浏览器还需加载约 14.8MB 的 WASM 引擎。首次加载较慢，需要服务器能访问 GitHub 和 Hugging Face。本地擦字和抠图后续使用服务器及浏览器缓存，不产生模型 API 调用费。

可在本机预下载：

```bash
npm run editor:models
```

可用 `EDITOR_MODEL_CACHE_DIR` 指定可写的持久化缓存目录。模型准备失败会明确提示，可手动重试；处理过程中可以取消。页面关闭、刷新或离开后编辑状态不保留，请先导出 PNG。组件与模型许可见 [开源声明](docs/third-party/editor-notices.md)。

## 配置

把密钥放在本地环境变量或未提交的 `.env` 文件中，不要写入源码或构建产物。

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `OPENAI_API_KEY` | 使用主服务的 AI 功能时必填 | 无 |
| `OPENAI_BASE_URL` | 图片、视频和语音共用的主网关地址 | `https://wasai.soyoung.com` |
| `OPENAI_BACKUP_API_KEY` | 备用服务 API 密钥；`OPENAI_PROVIDER=backup` 时使用 | 无 |
| `OPENAI_BACKUP_BASE_URL` | 备用网关地址；未设置时使用 wasai | `https://wasai.soyoung.com` |
| `OPENAI_PROVIDER` | 图片、视频和语音共用的网关，填 `primary` 或 `backup` | `primary` |
| `OPENAI_IMAGE_MODEL` | 客户端未传模型时使用的默认图片模型 | `gpt-image-2.6-flare` |
| `PORT` | 本机端口 | `3001` |
| `IMAGE_RATE_LIMIT_PER_HOUR` | 图片生成和编辑器局部修改接口分别计数，每小时请求上限，`0` 关闭限流 | `20` |
| `MAX_UPLOAD_IMAGES` | 主工作台单次参考图数量上限，页面同步读取，可设为 `1`～`16` | `4` |

参考图只支持 PNG、JPG 和 WebP：单张最大 20MB，单次请求所有参考图合计最大 40MB。服务端还会检查图片文件头；40MB 总量是不可调高的资源保护上限。

普通参考图会先等比压缩，不裁剪。编辑器局部修改的第一张 PNG 底图和蒙版按原样发送，保证尺寸和坐标一致。上游图片请求串行执行，每次操作只提交一次；超时或断线后请先确认上游是否已经受理，再决定是否手动重试。

主服务使用 `OPENAI_BASE_URL` 与 `OPENAI_API_KEY`。切换备用服务时设置 `OPENAI_PROVIDER=backup`，服务端会改用 `OPENAI_BACKUP_BASE_URL` 与 `OPENAI_BACKUP_API_KEY`；不设置备用地址时默认使用 `https://wasai.soyoung.com`。修改环境变量后需要重启服务。

图片生成使用以下上游能力。视频和语音所需的接口见文末。

- `POST /v1/images/generations`：无参考图时文生图。
- `POST /v1/images/edits`：有参考图或基于最终图追加修改。
- `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`，以及 `image[]` 多文件字段。
- `MiniMax-H3-Image` 和 `MiniMax-H3-Image-Highspeed` 支持文生图与参考图编辑。自动尺寸按 1K 请求，单次请求一张完整图片。网关返回临时链接时，浏览器会尝试把图片读入本地历史。若跨域访问受限，请在链接过期前手动保存。两款模型均不支持局部蒙版，编辑器会过滤它们。
- 其他图片模型通过 `/v1/images/generations` 和 `/v1/images/edits` 请求上游 SSE（`stream=true`、`partial_images=1`），并通过浏览器端 SSE 返回图片。阶段性预览是可选的，上游只返回完成事件也能正常处理；若上游返回普通 JSON，仍兼容解析最终图片。

服务端不会在 Images API 不兼容时静默回退到其他接口，以免改变生成语义。更换兼容服务后应分别验证以上两个端点。

`/v1/models` 列出 `wan2.7-image` 只说明模型可见，不能据此判断网关是否支持参考图或蒙版编辑。若编辑请求返回 `404 Api not found.`，应检查网关中该模型的渠道与编辑接口适配；单纯重新提交、修改图片尺寸或只改模型名不能补齐上游接口。页面会显示具体原因并保留所选模型、参考图和蒙版。若上游返回 `insufficient_quota` 或套餐额度耗尽，则显示额度提示；普通每分钟限流仍单独提示。

Wan 2.7 的官方原生图像编辑使用多模态 `input.messages`，局部编辑使用原图坐标的 `parameters.bbox_list`，与本项目使用的 OpenAI `image[]` / PNG `mask` 协议不同。使用 Wan 进行局部修改时，网关必须提供相应适配。官方接口说明：[万相 2.7 图像生成与编辑](https://help.aliyun.com/zh/model-studio/wan-image-generation-and-editing-api-reference)。本项目不会通过丢弃参考图或蒙版来绕过不兼容错误。

## API

`GET /api/models?type=image|video|video-tools|audio`，每次选择一种类型。

`type` 必填，且只能传一次。缺少参数、重复传参或使用其他类型都会返回 HTTP 400。服务端用当前配置的网关和密钥请求 `GET /v1/models`，按类型筛选、去重后返回 `models`、`defaultModel` 和 `source: "upstream"`。每次请求都重新获取目录，提交生成任务前也会校验所选模型。上游请求失败或响应格式错误时返回 HTTP 502。

- `image` 返回上游可见的两款 H3 图片型号及 `supported_endpoint_types` 包含 `image-generation` 的模型。只有整个列表都没有声明该字段时，才按其他已知图片模型名称识别。优先选择 `OPENAI_IMAGE_MODEL`，缺失时取第一项。响应还包含参考图上限 `maxReferenceImages`。没有可用图片模型时返回 HTTP 502。
- `video` 从上游目录选出 `video-models.mjs` 中已适配的型号，以及 `supported_endpoint_types` 明确含有 `video-generation` 或 `/v1/videos` 的型号。通用的 `openai` 标记无法单独证明视频能力。优先选择 `MiniMax-H3`，缺失时取第一项。没有可用视频模型时返回空列表、空默认值和 `message` 提示。
- `video-tools` 返回可用的 H3 提示词优化和 2K 再生成工具。两者各有自己的参数和计费，独立于视频生成模型下拉框。
- `audio` 返回当前网关授权且工作台已适配的语音模型，前端按配音、转写、问答、实时对话分组。

图片模型响应示例

```json
{
  "models": ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
  "defaultModel": "gpt-image-2.6-flare",
  "maxReferenceImages": 4,
  "source": "upstream"
}
```

`POST /api/editor/refine-image-stream`

图片编辑器局部修改使用 `multipart/form-data`，上游须支持 PNG 透明蒙版，不支持时返回错误，不会退回整图重绘。成功接收后与图片生成共用 SSE 流。接受 `prompt`、`model`、`size`、`images` 和独立的 `mask` 文件。第一张 `images` 必须为 PNG 底图；`mask` 必须为相同尺寸、带透明通道的 PNG，透明区域表示允许编辑。最多 16 张参考图加 1 张蒙版，所有文件合计不超过 40MB，单张不超过 20MB。

`POST /api/generate-image-stream`

使用 `multipart/form-data` 传入：

- `prompt`：必填，去除首尾空白后不能为空，最多 2000 个字符。
- `model`：前端传入从 `/api/models?type=image` 获取的图片模型。直接调用时可省略，服务端使用当前目录中的默认模型。
- `size`：可省略，默认 `auto`；也可传已选图片模型支持的 `WIDTHxHEIGHT`。除 `auto` 外，宽高必须都是 16 的倍数，比例在 1:3～3:1，最长边不超过 3840px，总像素为 655,360～8,294,400。
- `images`：可选的一个或多个参考图片。是否存在参考图就是服务端选择“生成”或“编辑”的唯一依据，不接受客户端 `mode`。

浏览器接口始终返回 SSE，并立即发送响应头。事件包括 `status`、`heartbeat`、`partial_image`、`final_image`、`done` 和 `error`；生成和参考图编辑均支持可选的阶段性预览，仅 `final_image` 携带最终图片，`done` 只标记结束。响应头 `X-Request-ID` 以及图片/错误事件中的 `requestId` 可用于定位请求。

上游的 `keepalive`、`heartbeat` 及 SSE 注释会立即转成 `heartbeat`，带 `source: "upstream"`；项目每 20 秒额外发送 `source: "local"` 心跳。只有上游实际发送数据，才能维持上游到网关这一段的连接；本地心跳只能维持项目到浏览器这一段。因此 SSE 能缓解上游静默导致的约 36 秒网关超时，但不能保证所有 504 都消失。该逻辑由图片生成和编辑器局部修改共用。

服务端会记录不含敏感内容的单行请求指标，例如操作类型、参考图数量与总字节数、尺寸、上游端点、模型、HTTP 状态和各阶段耗时。`upstreamResponseMode` 标明实际接收的是 `sse`、`json` 还是未识别类型的 `unknown`，`firstUpstreamEventMs` 和 `upstreamHeartbeatCount` 分别记录首个上游事件耗时与上游保活次数，可据此确认真正的上游流式响应。日志不会记录图片、Base64、完整提示词、API Key 或 Authorization。

## 校验

```bash
npm run typecheck  # 所有前端 TypeScript 文件，含未使用的变量和参数
npm test           # 自动构建前端，运行全部测试；使用模拟上游和临时视频目录
```

## 项目结构

- `index.js`：本机服务入口，挂载路由和静态资源。
- `workspaces.json`：前端主导航和服务端页面路由共用的路径与名称。
- `model-catalog.js` 负责网关配置、查询模型目录及按功能筛选。
- `image-api.js`、`image-request.js`、`image-uploads.js`、`image-stream.js`：图片路由、模型与请求校验、上传和流式响应。
- `editor-models.js` 管理图片编辑所需的本地模型。
- `media-models.mjs` 维护 H3 图片、视频辅助工具、语音模型和音色配置。各模型可搜索的预设音色保存在 `voice-catalog.mjs`。
- `audio-api.js` 处理配音、转写和音频问答，`audio-realtime.js` 转发实时语音会话。
- `video-models.mjs` 为模型目录、表单和服务端校验提供共用的型号及参数配置。
- `video-api.js` 管理视频任务，`video-protocols.js` 适配上游的创建与查询协议，`video-artifacts.js` 保存成片。
- `frontend/src/model-guide.mjs` 和 `ModelGuide.tsx` 提供各工作台共用的模型说明。新增型号先显示通用说明，模型可见性由网关目录决定。
- `frontend/src/`：工作台、共享模型列表和图片流处理、浏览器图片与 PDF 工具、历史记录。
- `frontend/dist/`：可重新构建的前端输出，不纳入版本管理。

## 视频生成 `/video`

工作台支持文生视频和单张参考图生成视频，沿用图片服务的网关和服务端密钥。页面通过 `GET /api/models?type=video` 加载可选模型。模型出现在目录中仅表示当前密钥能看到该型号，生成还需要网关为它配置匹配的渠道和任务接口。

| 页面选项 | 提交的模型 ID | 时长（整数秒） | 清晰度 |
| --- | --- | --- | --- |
| MiniMax-H3 | `MiniMax-H3` | 4–15 | 768P、2K |
| MiniMax-H3-Highspeed、MiniMax-H3-Lite | `MiniMax-H3-Highspeed`、`MiniMax-H3-Lite` | 4–15 | 480P、768P |
| MiniMax-H3-Max | `MiniMax-H3-Max` | 5–15 | 480P、768P |
| HappyWan | `happywan` | 2–45 | 480P、720P、1080P |
| Wan 3.0 | `wan3.0-video` | 2–30 | 480P、720P、1080P |

浏览器向 `POST /api/video/tasks` 提交任务。上表 6 款模型都可以设置声音，默认为有声。文生视频可选 16:9、9:16、1:1、4:3、3:4、21:9。模型切换后，提交按钮上方显示实际将使用的参数。

- HappyWan 和 Wan 3.0 通过哇噻的 `POST /v1/videos` 创建任务。请求使用顶层字段 `model`、`prompt`、`seconds`（字符串）、`resolution`、`ratio`、`audio`，首帧使用 `media` 数组。HappyWan 设置 `metadata.parameters.reference_task_type` 为 `auto`，Wan 3.0 设置 `prompt_extend` 为 `false`。
- MiniMax H3 系列常规 768P 文生视频也通过 `POST /v1/videos`，发送 `seconds`、`size` 和 `metadata`。指定首帧、静音、480P 或 2K 时，改用 `POST /v2/video_generation` 发送 `content` 和整数 `duration`，静音时设置 `generate_audio` 为 `false`。每次只选一个创建接口。
- 其他由网关明确标注支持视频生成的型号可以用默认参数文生视频。工作台只向 `POST /v1/videos` 发送 `model` 和 `prompt`。需要额外必填参数的型号还需单独适配。
- 新任务从 V1 响应读取 `id`，从 V2 响应读取 `task_id`。服务端使用相同网关和密钥，通过 `GET /v1/videos/:id` 查询进度。状态变成 `completed` 后，用 `GET /v1/videos/:id/content` 下载 MP4。外部存储地址不会收到网关密钥。旧任务保留原查询协议。
- 图生视频使用 `ratio: adaptive`，由模型根据首帧决定画幅。参考图支持 JPG、PNG、WebP，最大 10MB。发送前自动校正方向，等比缩至最长边不超过 1920 像素并编码为 JPEG，不裁切。两款 Wan 模型的首帧短边至少 240 像素，长短边比例不超过 8:1。

### 视频辅助工具

两项工具都通过 `POST /api/video/tasks` 提交，使用独立的 `clientRequestId`，**每次使用都会单独计费**。

- **优化提示词**使用 `MiniMax-H3-Context-IR`。填写画面描述，选择 4–15 秒和画幅，可附首帧。服务端调用 `POST /v2/h3_context_ir`，通过 `GET /v2/query/video_generation/:id` 读取 `task.content.prompt`。页面先预览，点击应用才会改写输入框，支持撤销。生成视频需要再次手动提交。
- **再生成 2K 视频**使用 `MiniMax-H3-Regeneration`。在历史中选中最近 7 天成功生成的标准版 `MiniMax-H3` 768P 视频，点击再生成。浏览器只需传本地 `sourceId`、模型和提交编号。服务端向同一网关的 `POST /v2/video_regeneration` 发送原任务 ID，保留原片并另存结果。需原账号和网关开通按任务 ID 再生成的权限。若网关的 Videos 查询返回 404 或 405，会改用 H3 原生查询接口读取同一任务。

### 任务与本地成片

- 浏览器先获取本地任务编号，再轮询 `/api/video/tasks/:id`。最近 12 个任务保存在本浏览器，刷新页面可继续查看；提交响应丢失时通过 `/api/video/requests/:clientRequestId` 找回任务。
- 服务端任务元数据保存在 `.cache/video-tasks/`（已忽略），不写入参考图或 API Key。创建后立即保存上游任务编号。服务运行期间每 5 秒在后台查询未完成任务，关闭浏览器后仍会继续查询和保存；重启后也会用原编号恢复查询，不会重新生成。
- 创建任务遇到 503、504、连接断开或缺少上游任务编号时显示「结果待确认」，不会自动重试生成。可展开「任务信息」，用上游请求编号核对网关日志。仅有请求编号时无法查询视频进度，平台任务列表也可能没有记录。接受任务后，查询失败会保留运行状态和按钮锁定，后续只重试读取状态；成功或明确失败后解锁。全局最多同时运行两个任务。
- 成功后自动以流式下载保存到 `output/videos/<本地任务编号>.mp4`（`output/` 已忽略），不将整段视频读入内存。只有下载完整且检查 MP4 文件头与响应长度后，才原子切换为正式文件；单文件最大 1GB，单次下载最长 10 分钟。已有成功任务会自动迁移到本地。
- 预览使用 `/api/video/tasks/:id/video`，支持 HTTP Range 分段播放；下载使用同一路径加 `?download=1`。页面和公开任务数据不再使用上游临时签名链接，本地文件无上游签名有效期限制。保存失败可点击「重试保存」，不会重新生成。新版会显示网关返回的下载错误码。旧任务使用的签名链接若返回 401/403/404，会先用原任务编号刷新一次链接再尝试下载。
- 请一并保留 `output/videos/` 和 `.cache/video-tasks/`。删除这些目录会丢失任务记录或本地副本。

## 语音工作台 `/audio`

通过 `GET /api/models?type=audio` 加载已授权的网关语音模型。调用网关前服务端会再次校验模型权限和用途，密钥仅在服务端使用。工作台单独提供本机 ZipVoice，模型文件就绪后离线也能配音。音频和文字结果保留在当前页面，请在刷新或离开前下载。网络中断不会自动重发，遇到异常请先用请求编号核对网关日志。

| 功能 | 模型 | 操作 |
| --- | --- | --- |
| 文字配音 | `speech-2.8-turbo`、`speech-2.8-hd`、`stepaudio-2.5-tts`、`qwen-audio-3.0-tts-plus` | 选择音色，输入最多 1000 字，生成后可试听和下载 |
| 本机克隆配音 | `zipvoice-local` | 用自己的音色朗读中英文台词，最多 1000 字，可下载 24 kHz 单声道 WAV |
| 语音转写 | `stepaudio-2.5-asr`、`qwen-audio-3.0-asr-flash` | 复制、下载 TXT 或导出 SRT。若模型没有时间戳，按录音时长和句长估算并提示校对 |
| 音频问答 | `stepaudio-2.5-chat` | 上传录音并输入最多 1000 字的问题，可下载回答 |
| 实时对话 | `stepaudio-2.5-realtime`、`qwen-audio-3.0-realtime-plus` | 手动连接后点击开始说话，再点击结束并发送，可连续对话 |

网关配音可按名称、语言、风格或音色 ID 搜索。MiniMax 两个版本共用 327 个预设，StepAudio 有 66 个，千问有 599 个（含 597 个基础音色）。这些是厂商目录中的候选项，实际可用性取决于当前网关和账号。

网关普通请求使用 `multipart/form-data`。配音向 `POST /api/audio/speech` 提交 `model`、`voice` 和 `input`。转写向 `POST /api/audio/transcribe` 提交 `model` 和 `file`，问答向 `POST /api/audio/chat` 额外提交问题 `input`。输入文件限单个 WAV 或 MP3，最大 20 MB。三个接口分别使用上游 `/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/chat/completions`。

实时对话需要支持 AudioWorklet 的浏览器。使用同源 WebSocket `/api/audio/realtime?model=…` 连接服务端，再由服务端连接上游 `/v1/realtime`。开始说话后才请求麦克风权限，录音时实时上传单声道 PCM，每轮最多 60 秒。回复以 24 kHz 播放，同时显示文字。空闲两分钟、切换模型或离开页面均会断开连接。

### 克隆声音

1. 进入「文字配音」或「实时对话」，点击「＋ 克隆声音」。仅使用自己的声音或已取得说话人授权的录音。
2. 填写音色名称，用麦克风录制 3～15 秒单人朗读，或选择浏览器能解码的 WAV、MP3、M4A 文件（最多 10 MB）。麦克风录音 14 秒自动停止。建议在安静环境下用自然语速朗读示例稿。
3. 试听录音并核对原文，确保文字和实际说话内容一致。确认授权后点击「保存并使用音色」。可保存多个音色，在音色下拉框中选择和删除。
4. 文字配音选中克隆音色后自动切换为 ZipVoice。实时对话可在连接前选择「回复音色」并点击「试听克隆」。连接后更换音色需要先断开。

本机运行 [ZipVoice](https://k2-fsa.github.io/sherpa/onnx/tts/zipvoice.html)，每次根据参考录音和原文合成，无需单独训练。首次保存音色会从 GitHub 下载模型和声码器（合计约 156 MiB），校验 SHA-256 后使用系统的 `tar` 解包，缓存在 `.cache/voice-models/`。可用 `npm run voice:prepare` 提前准备。本机同时合成一段语音，克隆配音和试听均不调用网关。

参考录音和原文保存在本机项目的 `output/voices/`，不要公开或分享这个目录。同一台机器上能打开此服务的用户可使用已保存音色。删除音色会同时删除保存的录音和原文，已下载的配音文件保留。

实时对话仍会将当轮麦克风输入发给所选网关模型，按网关用量计费。选用克隆音色后，工作台等待文字回复完成，再由本机 ZipVoice 朗读，通常多等几秒。千问请求文字回复，StepAudio 仍请求文字和音频，只播放本机合成结果。若上游未返回可朗读的文字，工作台提示错误并结束会话。

### 本机音色接口

- `GET /api/audio/voices` 返回模型准备状态及音色编号、名称、时长。
- `POST /api/audio/voices` 使用表单字段 `name`、`transcript`、`consent=yes` 和 `file`。浏览器解码并转换录音后，以 `application/octet-stream` 发送 24 kHz 单声道 PCM16 小端数据。
- `DELETE /api/audio/voices/:id` 删除本机音色。配音沿用 `POST /api/audio/speech`，传入 `model=zipvoice-local`、`voice=<音色编号>` 和 `input`。
- 实时连接可追加 `voice=<模型预设音色 ID>` 或 `clone=<本机音色编号>`，不传时使用模型默认音色。本机音色编号、参考录音和录音原文均不转发给网关。
