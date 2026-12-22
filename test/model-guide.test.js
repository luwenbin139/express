const { test } = require('node:test');
const assert = require('node:assert/strict');
const { modelGuide } = require('../frontend/src/model-guide.mjs');
const { h3Images, videoTools, audioProfiles } = require('../media-models.mjs');
const { videoProfile } = require('../video-models.mjs');

const images = [
  ...h3Images,
  'gpt-image-2.6-flare',
  'gpt-image-2.6-sunburst',
  'wan2.7-image',
  'wan2.7-image-pro',
  'qwen-image-3.0-pro',
];
const videos = [
  'MiniMax-H3',
  'MiniMax-H3-Lite',
  'MiniMax-H3-Max',
  'MiniMax-H3-Highspeed',
  'happywan',
  'wan3.0-video',
];

test('all 24 models have a distinct practical description and a display name', () => {
  const summaries = new Set();
  for (const id of [...images, ...videos, ...videoTools, ...audioProfiles.map((p) => p.id)]) {
    const { name, summary } = modelGuide(id);
    assert.ok(name && summary.length >= 10, id);
    assert.doesNotMatch(summary, /暂无|尚未|undefined/);
    assert.ok(!summaries.has(summary), id);
    summaries.add(summary);
  }
  assert.equal(summaries.size, 24);
});

test('video descriptions match the actual duration and resolution controls', () => {
  for (const id of videos) {
    const { minDuration, maxDuration, resolutions } = videoProfile(id);
    const { specs } = modelGuide(id);
    assert.ok(specs.includes(minDuration + '–' + maxDuration + ' 秒'));
    assert.ok(specs.includes(resolutions.join(' / ')));
  }
  assert.match(modelGuide(videoTools[0]).summary, /提示词/);
  assert.match(modelGuide(videoTools[1]).summary, /768P.*2K/);
});

test('guides do not advertise unsupported editing or invent features for new models', () => {
  for (const id of h3Images) assert.match(modelGuide(id).specs, /1K/);
  assert.match(modelGuide('wan2.7-image', 'editor').specs, /蒙版/);
  assert.match(modelGuide('future-video', 'video').summary, /默认参数/);
  assert.match(modelGuide('future-image', 'image').summary, /网关/);
  assert.equal(modelGuide('constructor', 'image').name, 'constructor');
  assert.equal(modelGuide(''), null);
});
