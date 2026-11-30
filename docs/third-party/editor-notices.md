# 图片编辑器开源组件

`/editor` 的本地处理无需付费图片 API。模型下载到服务器缓存，再传给浏览器；用户图片及涂抹区域只在浏览器内处理。

| 组件 | 用途 | 许可与来源 |
| --- | --- | --- |
| Fabric.js 7.4.0 | 文字编辑、变换、画布及 PNG 导出 | MIT，https://github.com/fabricjs/fabric.js |
| ONNX Runtime Web 1.31.1 | 浏览器 WebAssembly 推理 | MIT，https://github.com/microsoft/onnxruntime |
| U²-Net / u2netp | 主体分割、背景去除 | Apache-2.0，https://github.com/xuebinqin/U-2-Net；ONNX 权重由 https://github.com/danielgatis/rembg 发布 |
| LaMa | 涂抹区域背景修复 | Apache-2.0，https://github.com/advimman/lama |
| LaMa ONNX 量化模型 | LaMa 浏览器部署 | Apache-2.0，https://huggingface.co/Carve/LaMa-ONNX 与 https://huggingface.co/othytenk/lama-int4-int8 |

LaMa 量化权重固定在修订 `b52ebb642126086fe3da1524a3b1d7629ae4c6a9`，使用 `lama_int4_int8_r4.onnx`。量化模型作者把卷积权重改为 int4/int8，并将 Fourier 单元重写为秩不高于 4 的算子；应用没有再修改权重。

LaMa: Suvorov et al., “Resolution-robust Large Mask Inpainting with Fourier Convolutions”, WACV 2022。其训练使用 Places2，鸣谢 Places2 作者。

U²-Net: Qin et al., “U²-Net: Going Deeper with Nested U-Structure for Salient Object Detection”, Pattern Recognition, 2020。

许可证原文见本目录。分发修改版时保留相应版权和许可声明。
