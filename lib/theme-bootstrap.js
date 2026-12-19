const THEME_STORAGE_KEY = "mimir-theme";

const THEME_BOOTSTRAP_SCRIPT =
  "(function(){try{var t=localStorage.getItem('" +
  THEME_STORAGE_KEY +
  "');" +
  "if(!t)t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';" +
  "if(t==='light')document.documentElement.dataset.theme='light';}catch(e){}})();";

function sha256Base64(value) {
  // Node.js (build/test) path
  if (typeof globalThis !== "undefined" && globalThis.process?.versions?.node) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const crypto = require("crypto");
    return crypto.createHash("sha256").update(value).digest("base64");
  }
  throw new Error("sha256Base64 requires Node.js");
}

const THEME_BOOTSTRAP_SCRIPT_HASH = `sha256-${sha256Base64(THEME_BOOTSTRAP_SCRIPT)}`;

module.exports = {
  THEME_STORAGE_KEY,
  THEME_BOOTSTRAP_SCRIPT,
  THEME_BOOTSTRAP_SCRIPT_HASH,
};
