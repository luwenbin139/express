# AI Image Studio

仅在本机运行的图片、英语素材和视频工作台。Express 从同一个端口提供 React 页面和 API。浏览器里的图片工具可以独立使用；AI 生成、识别和模型局部编辑仍会向配置的上游发送请求，可能产生费用。

## 本地启动

需要 Node.js 22.13 或更高版本（与前端 PDF 依赖一致）。首次安装或依赖发生变化时，在项目根目录执行：

```bash
npm ci
npm run frontend:install
```

日常只需运行 `npm start`，然后打开 `http://localhost:3001`（已设置 `PORT` 时以启动日志为准）。启动时自动重新构建前端，不需要数据库、容器或另一个开发服务器。只监听 `127.0.0.1`，不接受其他网站的跨域请求。

**建议一直用同一个浏览器、主机名和端口**。例如 `localhost` 和 `127.0.0.1` 的浏览器历史、草稿和视频列表互不相通。模型缓存、视频任务和成片在项目的 `.cache/`、`output/`，不要当成构建产物清理。

开发前端时可另开终端运行 `npm run dev --prefix frontend` 监听变化，构建完成后刷新原页面即可。修改后端或 `.env` 后请重启。

## 功能

- 文生图与参考图编辑，支持 PNG、JPG、WebP 参考图和 SSE 流式预览
- 独立英语图片工作台 `/english`：人物特征提取与审核、角色图、教材场景图和道具修改；默认使用文档中的场景提示词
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

本地擦字、抠图、覆盖和图层编辑不调用付费图片接口，也不需要 `OPENAI_API_KEY`；其中模型推理在浏览器 Worker 中执行，不上传用户图片。**模型局部修改使用已配置的图片 API，会上传当前画面与选区蒙版，费用取决于上游服务商**，模型清单从 `/api/image-models` 获取。生成期间可取消；模型返回分辨率不同会按整图坐标适配后合成，包含填充边距的坐标换算；请求失败时保留当前图片和选区，选区外由本地合成保留。字体使用本机字体；成品图旧文字需先擦除，不能自动恢复成原来的文字图层。复杂背景建议分小块擦除，抠图边缘需要检查。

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
| `OPENAI_BASE_URL` | 兼容 OpenAI Images API 的服务地址 | `https://wasai.soyoung.com` |
| `OPENAI_BACKUP_API_KEY` | 备用图片服务 API 密钥；`OPENAI_PROVIDER=backup` 时使用 | 无 |
| `OPENAI_BACKUP_BASE_URL` | 备用兼容 OpenAI Images API 的服务地址；未设置时使用 wasai | `https://wasai.soyoung.com` |
| `OPENAI_PROVIDER` | 当前使用的图片服务，填 `primary` 或 `backup` | `primary` |
| `OPENAI_IMAGE_MODEL` | 客户端未传模型时使用的默认图片模型 | `gpt-image-2.6-flare` |
| `ENGLISH_VISION_MODEL` | 英语工作台的人物特征识别模型，需支持图像输入；不影响图片模型 | `gpt-5.6` |
| `PORT` | 本机端口 | `3001` |
| `IMAGE_RATE_LIMIT_PER_HOUR` | 图片和英语接口分别计数，每小时请求上限，`0` 关闭限流 | `20` |
| `MAX_UPLOAD_IMAGES` | 主工作台单次参考图数量上限，页面同步读取，可设为 `1`～`16` | `4` |

参考图只支持 PNG、JPG 和 WebP：单张最大 20MB，单次请求所有参考图合计最大 40MB。服务端还会检查图片文件头；40MB 总量是不可调高的资源保护上限。

普通参考图会先等比压缩，不裁剪。局部精修的第一张 PNG 底图和蒙版按原样发送，保证尺寸和坐标一致。上游图片请求串行执行，每次操作只提交一次；超时或断线后请先确认上游是否已经受理，再决定是否手动重试。

主服务使用 `OPENAI_BASE_URL` 与 `OPENAI_API_KEY`。切换备用服务时设置 `OPENAI_PROVIDER=backup`，服务端会改用 `OPENAI_BACKUP_BASE_URL` 与 `OPENAI_BACKUP_API_KEY`；不设置备用地址时默认使用 `https://wasai.soyoung.com`。修改环境变量后需要重启服务。

当前默认上游必须同时兼容以下能力：

- `POST /v1/images/generations`：无参考图时文生图。
- `POST /v1/images/edits`：有参考图或基于最终图追加修改。
- `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`，以及 `image[]` 多文件字段。
- `/v1/images/generations` 和 `/v1/images/edits` 均请求上游 SSE（`stream=true`、`partial_images=1`），并通过浏览器端 SSE 返回图片。阶段性预览是可选的，上游只返回完成事件也能正常处理；若上游返回普通 JSON，仍兼容解析最终图片。

服务端不会在 Images API 不兼容时静默回退到其他接口，以免改变生成语义。更换兼容服务后应分别验证以上两个端点。

`/v1/models` 列出 `wan2.7-image` 只说明模型可见，不能据此判断网关是否支持参考图或蒙版编辑。若编辑请求返回 `404 Api not found.`，应检查网关中该模型的渠道与编辑接口适配；单纯重新提交、修改图片尺寸或只改模型名不能补齐上游接口。页面会显示具体原因并保留所选模型、参考图和蒙版。若上游返回 `insufficient_quota` 或套餐额度耗尽，则显示额度提示；普通每分钟限流仍单独提示。

Wan 2.7 的官方原生图像编辑使用多模态 `input.messages`，局部编辑使用原图坐标的 `parameters.bbox_list`，与本项目使用的 OpenAI `image[]` / PNG `mask` 协议不同。使用 Wan 进行局部修改时，网关必须提供相应适配。官方接口说明：[万相 2.7 图像生成与编辑](https://help.aliyun.com/zh/model-studio/wan-image-generation-and-editing-api-reference)。本项目不会通过丢弃参考图或蒙版来绕过不兼容错误。

英语工作台使用独立接口，最多 16 张参考图、单张 20MB、总计 40MB。人物特征识别需配置可用的视觉模型；识别失败时可手动填写并审核特征。场景角色图必须填写对应关系。

`/english` 下方提供分镜精修区，可直接导入已有成图或载入上方生成结果：

- 矩形、多边形、笔刷和擦除选区，独立图层、显隐、锁定、排序、透明度及四角透视变形。
- 依据选区导入同尺寸修订图，或通过局部精修接口请求模型编辑；结果只在本地选区内合成，选区外保留原画面。选区复制不会自动修补原位置的内容。
- 原图等比叠加、差异显示和对应关键点偏差检查。关键点偏差以画布长边为基准，不代表整体还原度评分。
- 最近12步工程撤销/重做、浏览器 IndexedDB 自动草稿、工程 JSON 下载/恢复、无辅助标记的最终 PNG 导出。草稿不包含撤销历史或尚未应用的选区，重要版本应下载工程备份。
- 进入场景任务时默认使用 2048×1152（16:9）。局部编辑会等比缩放并补齐到接口支持的16倍数尺寸，结果再还原到工程画布，避免拉伸或裁切分镜。
- 固定约束以飞书《AI生图规范及薪资标准 1》为准；提示词参考只提供结构，每张图的人物、表情、动作、衣服、道具和场景细节必须随当前分镜调整，不照搬示例。人物身份参考角色图，衣着配饰优先服从当前分镜。

局部精修接口要求上游支持 `mask` PNG透明蒙版。是否支持需以实际供应商验证为准；不支持时返回错误，不自动改为整图重绘。可改用外部完成的同尺寸修订图进行本地选区合成。

## API

`GET /api/image-models`

页面加载时，服务端使用当前选中的 provider 地址和密钥查询上游 `GET /v1/models`，筛选 `supported_endpoint_types` 包含 `image-generation` 的模型并去重。只有整个列表都没有声明该字段时，才按已知图片模型名称识别。返回 `models`、`defaultModel`（优先使用清单中的 `OPENAI_IMAGE_MODEL`，否则取第一项）、`maxReferenceImages` 和 `source: "upstream"`。提交图片请求时同样查询当前 provider 并校验模型，未显式指定模型时使用当前上游清单中的默认模型。

上游失败、格式错误或没有可用图片模型时返回 HTTP 502 和明确错误，不使用本地静态列表兜底。该列表只表示上游声明的图像生成能力，并不证明每个模型都支持参考图编辑、蒙版和全部尺寸；这些能力需分别实际验证。

```json
{
  "models": ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
  "defaultModel": "gpt-image-2.6-flare",
  "maxReferenceImages": 4,
  "source": "upstream"
}
```

`POST /api/english/extract-character` 和 `POST /api/english/generate-image-stream` 分别服务于新页面的人物特征识别和图片生成；图片生成允许更长的场景提示词和最多 16 张参考图。

`POST /api/english/refine-image-stream` 使用相同SSE返回格式，接受 `prompt`、`model`、`size`、`images` 和独立的 `mask` 文件。第一张 `images` 必须为PNG底图；`mask` 必须为相同尺寸、带透明通道的PNG，透明区域表示允许编辑。最多16张参考图加1张蒙版，所有文件合计不超过40MB，单张不超过20MB。

`POST /api/generate-image-stream`

使用 `multipart/form-data` 传入：

- `prompt`：必填，去除首尾空白后不能为空，最多 2000 个字符。
- `model`：前端始终显式传入从 `/api/image-models` 获取的模型；直接调用接口时可省略，此时由服务端 `OPENAI_IMAGE_MODEL` 决定。仅支持 `/api/image-models` 返回的模型。
- `size`：可省略，默认 `auto`；也可传已选图片模型支持的 `WIDTHxHEIGHT`。除 `auto` 外，宽高必须都是 16 的倍数，比例在 1:3～3:1，最长边不超过 3840px，总像素为 655,360～8,294,400。
- `images`：可选的一个或多个参考图片。是否存在参考图就是服务端选择“生成”或“编辑”的唯一依据，不接受客户端 `mode`。

浏览器接口始终返回 SSE，并立即发送响应头。事件包括 `status`、`heartbeat`、`partial_image`、`final_image`、`done` 和 `error`；生成和参考图编辑均支持可选的阶段性预览，仅 `final_image` 携带最终图片，`done` 只标记结束。响应头 `X-Request-ID` 以及图片/错误事件中的 `requestId` 可用于定位请求。

上游的 `keepalive`、`heartbeat` 及 SSE 注释会立即转成 `heartbeat`，带 `source: "upstream"`；项目每 20 秒额外发送 `source: "local"` 心跳。只有上游实际发送数据，才能维持上游到网关这一段的连接；本地心跳只能维持项目到浏览器这一段。因此 SSE 能缓解上游静默导致的约 36 秒网关超时，但不能保证所有 504 都消失。该逻辑由图片工作台、英语工作台和局部编辑共用。

服务端会记录不含敏感内容的单行请求指标，例如操作类型、参考图数量与总字节数、尺寸、上游端点、模型、HTTP 状态和各阶段耗时。`upstreamResponseMode` 标明实际接收的是 `sse`、`json` 还是未识别类型的 `unknown`，`firstUpstreamEventMs` 和 `upstreamHeartbeatCount` 分别记录首个上游事件耗时与上游保活次数，可据此确认真正的上游流式响应。日志不会记录图片、Base64、完整提示词、API Key 或 Authorization。

## 校验

```bash
npm run typecheck  # 所有前端 TypeScript 文件，含未使用的变量和参数
npm test           # 自动构建前端，运行全部测试；使用模拟上游和临时视频目录
```

## 项目结构

- `index.js`：本机服务入口，挂载路由和静态资源。
- `image-api.js`、`image-request.js`、`image-uploads.js`、`image-stream.js`：图片路由、模型与请求校验、上传和流式响应。
- `english-api.js`、`editor-models.js`、`minimax-video.js`、`video-artifacts.js`：英语工作台、编辑模型、视频任务与本地存储。
- `frontend/src/`：工作台、共享模型列表和图片流处理、浏览器图片与 PDF 工具、历史记录。
- `frontend/dist/`：可重新构建的前端输出，不纳入版本管理。

## MiniMax 视频工作台

访问 `/video`，支持文字描述或单张参考图生成视频、模型选择、任务状态、自动保存成片、本地预览及下载。导航栏新增「MiniMax 视频」。沿用当前图片服务的服务端 Key 和网关配置，浏览器不会接触 Key。

- 模型从当前 Key 的 `/v1/models` 动态读取，仅显示 `MiniMax-H3`、`MiniMax-H3-Highspeed`、`MiniMax-H3-Lite` 和 `MiniMax-H3-Max` 中可用的型号。目录可见只代表授权可见，实际生成能力仍需以真实调用为准。
- H3 使用原生异步接口：`POST /v2/video_generation` 创建一次任务，`GET /v2/query/video_generation/:task_id` 查询结果。不能使用模型广场自动生成的 Chat Completions 示例，视频模型会被发到聊天适配器而报 `unknown model`。画幅、时长和清晰度分别通过 `ratio`、`duration`、`resolution` 字段提交；H3 提供 768P / 2K，Highspeed / Lite / Max 提供 480P / 768P。H3 / Highspeed / Lite 为 4–15 秒，Max 为 5–15 秒，滑块按整数秒选择。
- 参考图支持 JPG、PNG、WebP，最大 10MB；发送前自动校正方向，等比缩至最长边 1920 像素并编码为 JPEG，不裁切。首帧图生模式使用 `ratio: adaptive`，画幅跟随参考图；固定画幅只用于文生视频。上游回传的 `ratio` 可能只是请求值，实际成片尺寸以视频元数据为准。
- 浏览器先获取本地任务编号，再轮询 `/api/video/tasks/:id`。最近 12 个任务保存在本浏览器，刷新页面可继续查看；提交响应丢失时通过 `/api/video/requests/:clientRequestId` 找回任务。
- 服务端任务元数据保存在 `.cache/video-tasks/`（已忽略），不写入参考图或 API Key。创建后立即保存上游任务编号。服务运行期间每 5 秒在后台查询未完成任务，关闭浏览器后仍会继续查询和保存；重启后也会用原编号恢复查询，不会重新生成。
- 创建任务遇到 504、连接断开或缺少上游编号时显示「结果待确认」，不会自动重试生成。接受任务后，查询失败会保留运行状态和按钮锁定，后续只重试读取状态；成功或明确失败后解锁。全局最多同时运行两个任务。
- 成功后自动以流式下载保存到 `output/videos/<本地任务编号>.mp4`（`output/` 已忽略），不将整段视频读入内存。只有下载完整且检查 MP4 文件头与响应长度后，才原子切换为正式文件；单文件最大 1GB，单次下载最长 10 分钟。已有成功任务会自动迁移到本地。
- 预览使用 `/api/video/tasks/:id/video`，支持 HTTP Range 分段播放；下载使用同一路径加 `?download=1`。页面和公开任务数据不再使用上游临时签名链接，本地文件无上游签名有效期限制。保存失败可点击「重试保存」，不会重新生成；遇到 401/403/404 会先用原任务编号刷新一次链接再尝试下载。
- 请一并保留 `output/videos/` 和 `.cache/video-tasks/`。删除这些目录会丢失任务记录或本地副本。
