// Shared by the catalog, task validation and the form. Availability still comes from /v1/models.
const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const h3 = {
  family: 'h3', minDuration: 4, maxDuration: 15,
  ratios, resolutions: ['480P', '768P'], defaultResolution: '768P',
};
const wan = {
  family: 'wan', minDuration: 2, maxDuration: 30,
  ratios, resolutions: ['480P', '720P', '1080P'], defaultResolution: '720P',
};
export const defaultVideoModel = 'MiniMax-H3';
const profiles = new Map([
  [defaultVideoModel, { ...h3, resolutions: ['768P', '2K'] }],
  ['MiniMax-H3-Highspeed', h3],
  ['MiniMax-H3-Lite', h3],
  ['MiniMax-H3-Max', { ...h3, minDuration: 5 }],
  ['happywan', { ...wan, label: 'HappyWan', maxDuration: 45 }],
  ['wan3.0-video', { ...wan, label: 'Wan 3.0' }],
]);

export function videoProfile(model) {
  return profiles.get(model);
}

export function modelLabel(model) {
  return videoProfile(model)?.label ?? model;
}
