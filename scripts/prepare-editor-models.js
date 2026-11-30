const { MODELS, createModelStore } = require('../editor-models');
const store = createModelStore();
Promise.all(Object.keys(MODELS).map(async name => { await store.get(name); console.log(`${name} ready`); })).catch(error => { console.error(error.message); process.exitCode = 1; });
