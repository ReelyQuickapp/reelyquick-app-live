const STORE_NAME = "reelyquick-auth";

export function createMemoryStore() {
  const data = new Map();
  let seq = 0;
  let chain = Promise.resolve();
  const etagFor = () => `"${++seq}"`;
  const locked = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  };

  return {
    async getWithMetadata(key, options = {}) {
      return locked(() => {
        const entry = data.get(key);
        if (!entry) return null;
        const value = options.type === "json" ? JSON.parse(entry.value) : entry.value;
        return { data: value, etag: entry.etag, metadata: entry.metadata || {} };
      });
    },
    async get(key, options = {}) {
      return locked(() => {
        const entry = data.get(key);
        if (!entry) return null;
        if (options.type === "json") return JSON.parse(entry.value);
        return entry.value;
      });
    },
    async set(key, value, options = {}) {
      return locked(() => {
        const current = data.get(key);
        if (options.onlyIfNew && current) return { modified: false };
        if (options.onlyIfMatch && (!current || current.etag !== options.onlyIfMatch)) {
          return { modified: false };
        }
        const etag = etagFor();
        data.set(key, {
          value: typeof value === "string" ? value : String(value),
          etag,
          metadata: options.metadata || {},
        });
        return { modified: true, etag };
      });
    },
    async setJSON(key, value, options = {}) {
      return this.set(key, JSON.stringify(value), options);
    },
    async delete(key) {
      data.delete(key);
    },
    async list({ prefix = "" } = {}) {
      return {
        blobs: [...data.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      };
    },
  };
}

export async function getAuthStore() {
  if (globalThis.__RQ_TEST_STORE) return globalThis.__RQ_TEST_STORE;
  const { getStore } = await import("@netlify/blobs");
  return getStore({ name: STORE_NAME, consistency: "strong" });
}

export async function readJSON(store, key) {
  try {
    const entry = await store.getWithMetadata(key, { type: "json" });
    if (entry === null) return null;
    return entry;
  } catch {
    const raw = await store.getWithMetadata(key, { type: "text" });
    if (raw === null) return null;
    const text = typeof raw.data === "string" ? raw.data.trim() : "";
    if (!text) return { ...raw, data: null };
    try {
      return { ...raw, data: JSON.parse(text) };
    } catch {
      return { ...raw, data: text };
    }
  }
}

export async function casJSON(store, key, updater, attempts = 24) {
  for (let i = 0; i < attempts; i++) {
    const entry = await store.getWithMetadata(key, { type: "json" });
    const current = entry ? entry.data : null;
    const next = await updater(current);
    if (next === undefined) return { ok: false, current, skipped: true };
    const options = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    const result = await store.setJSON(key, next, options);
    if (result.modified) return { ok: true, value: next };
  }
  return { ok: false, conflict: true };
}
