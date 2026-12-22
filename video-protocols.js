const { promptModel, upscaleModel } = require('./media-models.mjs');
const { videoProfile } = require('./video-models.mjs');

function h3Content(prompt, image) {
  const content = [{ type: 'text', text: prompt }];
  if (image) content.push({ type: 'image_url', image_url: { url: image }, role: 'first_frame' });
  return content;
}

// Pick one submission format per task. Read-only status adapters are selected separately.
function videoSubmission(task, image) {
  const { model, prompt, resolution, duration, aspectRatio: ratio, audio } = task;
  if (model === promptModel) {
    return { path: '/v2/h3_context_ir', idField: 'task_id',
      body: { model: 'MiniMax-H3', content: h3Content(prompt, image), duration, ratio } };
  }
  if (model === upscaleModel) {
    return { path: '/v2/video_regeneration', idField: 'task_id',
      body: { model: 'MiniMax-H3', source_task_id: task.sourceTaskId, resolution: '2K' } };
  }
  const profile = videoProfile(model);
  if (!profile) return { path: '/v1/videos', body: { model, prompt }, idField: 'id' };
  const body = { model, prompt, seconds: String(duration) };
  if (profile.family === 'wan') {
    Object.assign(body, { resolution, ratio, audio });
    if (image) body.media = [{ type: 'first_frame', url: image }];
    if (model === 'happywan') body.metadata = { parameters: { reference_task_type: 'auto' } };
    else body.prompt_extend = false;
  } else if (profile.family === 'h3') {
    if (image || resolution !== '768P' || !audio) {
      const content = h3Content(prompt, image);
      const native = { model, content, duration, resolution, ratio };
      if (!audio) native.generate_audio = false;
      return { path: '/v2/video_generation', body: native, idField: 'task_id' };
    }
    body.size = '1280x768';
    body.metadata = { resolution, ratio };
  }
  return { path: '/v1/videos', body, idField: 'id' };
}

const gatewayStatuses = new Map([
  ['queued', 'queued'], ['in_progress', 'running'], ['completed', 'succeeded'],
  ['failed', 'failed'], ['canceled', 'cancelled'], ['cancelled', 'cancelled'],
]);
const videos = {
  queryPath: id => '/v1/videos/' + encodeURIComponent(id),
  contentPath: id => videos.queryPath(id) + '/content',
  result: payload => ({ status: gatewayStatuses.get(payload?.status), error: payload?.error }),
};

// Read-only adapters for native and legacy tasks. Never resubmit to migrate a task.
const dashScopeStatuses = new Map([
  ['PENDING', 'queued'], ['RUNNING', 'running'], ['SUCCEEDED', 'succeeded'],
  ['FAILED', 'failed'], ['CANCELED', 'cancelled'], ['CANCELLED', 'cancelled'],
]);
const dashScope = {
  queryPath: id => '/api/v1/tasks/' + encodeURIComponent(id),
  result(payload) {
    const output = payload?.output;
    if (!output) return null;
    return {
      status: dashScopeStatuses.get(output.task_status),
      content: { url: output.video_url || output.results?.video_url },
      error: { code: output.code || payload.code, message: output.message || payload.message },
    };
  },
};
const miniMax = {
  queryPath: id => '/v2/query/video_generation/' + encodeURIComponent(id),
  result: payload => payload?.task ?? payload,
};

function videoProtocol(task) {
  if (task.model === promptModel) return miniMax;
  if (task.protocol === 'wasai') return videos;
  if (task.protocol === 'dashscope') return dashScope;
  if (!task.protocol || task.protocol === 'minimax-v2') return miniMax;
  throw new Error('无法识别该视频任务的接口类型');
}

module.exports = { videoSubmission, videoProtocol };
