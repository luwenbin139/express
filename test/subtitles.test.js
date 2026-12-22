const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeSrt } = require('../frontend/src/subtitles.mjs');
test('SRT preserves service timestamps, including hour boundaries', () => {
  assert.equal(
    makeSrt('忽略', [{ start: 3599.9996, end: 3601.5, text: ' 你好 ' }]),
    '1\n01:00:00,000 --> 01:00:01,500\n你好\n',
  );
});
test('when the service only supplies text, estimates cover the full recording', () => {
  assert.equal(
    makeSrt('晴天。雨天。', [], 4.5),
    '1\n00:00:00,000 --> 00:00:02,250\n晴天。\n\n2\n00:00:02,250 --> 00:00:04,500\n雨天。\n',
  );
  assert.equal(makeSrt('晴天。', [], NaN), '');
  assert.equal(makeSrt('晴天。', [], 0), '');
});
