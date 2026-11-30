const { UserMemoryStore } = require('./user-memory.cjs');

globalThis.holdSettingsDelete = () => {
  const remove = UserMemoryStore.prototype.clear;
  UserMemoryStore.prototype.clear = function () {
    return new Promise(resolve => {
      globalThis.releaseSettingsDelete = () => {
        UserMemoryStore.prototype.clear = remove;
        remove.call(this);
        resolve();
      };
    });
  };
};

require('./agent-smoke-bootstrap.cjs');
