/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

// Run inference in a worker: slower devices can cancel without locking the editor.
ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1;
const sessions = new Map<string, ort.InferenceSession>();
const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = async ({ data }: MessageEvent<{ id: number; kind: 'repair' | 'cutout'; rgb: Float32Array; mask?: Float32Array }>) => {
  const { id, kind } = data;
  let inputs: Record<string, ort.Tensor> = {}, outputs: ort.InferenceSession.ReturnType | undefined;
  try {
    let session = sessions.get(kind);
    if (!session) {
      worker.postMessage({ id, status: `首次准备${kind === 'repair' ? '擦字修复' : '抠图'}模型，请稍候…` });
      const response = await fetch(`/api/editor/models/${kind === 'repair' ? 'lama' : 'u2netp'}.onnx`);
      if (!response.ok) throw new Error('模型加载失败，请检查服务器网络后重试');
      worker.postMessage({ id, status: '模型已下载，正在初始化本地处理引擎…' });
      session = await ort.InferenceSession.create(await response.arrayBuffer(), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      sessions.set(kind, session);
    }
    worker.postMessage({ id, status: kind === 'repair' ? '正在本机修复涂抹区域的背景…' : '正在本机识别主体并去除背景…' });
    const size = kind === 'repair' ? 512 : 320;
    inputs[session.inputNames[0]] = new ort.Tensor('float32', data.rgb, [1, 3, size, size]);
    if (kind === 'repair') inputs[session.inputNames.find(name => name === 'mask') || session.inputNames[1]] = new ort.Tensor('float32', data.mask!, [1, 1, size, size]);
    outputs = await session.run(inputs);
    const output = outputs[session.outputNames[0]], result = new Float32Array(output.data as Float32Array);
    worker.postMessage({ id, result }, [result.buffer]);
  } catch (reason) {
    worker.postMessage({ id, error: reason instanceof Error ? reason.message : '本地图片处理失败，请重试' });
  } finally {
    Object.values(inputs).forEach(value => value.dispose());
    if (outputs) Object.values(outputs).forEach(value => value.dispose());
  }
};
