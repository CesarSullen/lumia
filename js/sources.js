export const MODELS_BASE_URL =
  "https://cdn.jsdelivr.net/gh/cesarsullen/abo-models@main";

const DB_NAME = "lumia";
const CATEGORY_IDS = [
  "bedroom",
  "living",
  "dining",
  "office",
  "kitchen",
  "bath",
  "decor",
];

// Guess the catalog category from a product type, a folder name or a file name
export function categoryFor(text) {
  const raw = String(text).trim().toLowerCase();
  if (CATEGORY_IDS.includes(raw)) return raw;
  const t = raw.toUpperCase();
  if (
    /COFFEE|SIDE.?TABLE|END.?TABLE|SOFA|COUCH|ARMCHAIR|RECLINER|SECTIONAL|TV|BOOKCASE|SHELF|OTTOMAN|CABINET/.test(
      t,
    )
  )
    return "living";
  if (/BED|NIGHTSTAND|DRESSER|MATTRESS|WARDROBE/.test(t)) return "bedroom";
  if (/DESK|OFFICE/.test(t)) return "office";
  if (/KITCHEN|FRIDGE|REFRIGERATOR|OVEN|STOVE/.test(t)) return "kitchen";
  if (/BATH|TOILET|SINK|VANITY|SHOWER/.test(t)) return "bath";
  if (/TABLE|CHAIR|STOOL|BENCH|DINING/.test(t)) return "dining";
  return "decor";
}

// Amazon titles are long, so only the first part is shown
export function cleanName(text) {
  return String(text)
    .split(/,| - |\(/)[0]
    .replace(/[_-]+/g, " ")
    .trim()
    .slice(0, 46);
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kv");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", mode);
    const request = action(tx.objectStore("kv"));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const kvGet = (key) => run("readonly", (store) => store.get(key));
export const kvSet = (key, value) =>
  run("readwrite", (store) => store.put(value, key));
export const kvDelete = (key) => run("readwrite", (store) => store.delete(key));

export function kvClearPrefix(prefix) {
  return run("readwrite", (store) => {
    const request = store.getAllKeys();
    request.onsuccess = () => {
      request.result
        .filter((key) => String(key).startsWith(prefix))
        .forEach((key) => store.delete(key));
    };
    return request;
  });
}

// Remote catalog: only safe file names are accepted
export async function fetchRepoModels() {
  const response = await fetch(`${MODELS_BASE_URL}/models.json`);
  if (!response.ok) throw new Error("repo");
  const data = await response.json();
  const list = Array.isArray(data) ? data : data.models;
  if (!Array.isArray(list)) throw new Error("repo");
  return list
    .filter(
      (m) =>
        m &&
        /^[\w.-]+$/.test(String(m.id)) &&
        /^[\w./-]+$/.test(String(m.file)) &&
        !String(m.file).includes(".."),
    )
    .map((m) => ({
      id: `repo:${m.id}`,
      name: cleanName(m.name || m.id),
      category: categoryFor(
        m.category || `${m.productType || ""} ${m.name || ""}`,
      ),
      source: /abo/i.test(String(m.source || "")) ? "abo" : "repo",
      url: `${MODELS_BASE_URL}/${m.file}`,
      thumb: `${MODELS_BASE_URL}/thumbs/${m.id}.webp`,
    }));
}

// models.json inside the chosen folder gives names and types to the files
function indexMeta(list) {
  const meta = new Map();
  (Array.isArray(list) ? list : (list?.models ?? [])).forEach((m) => {
    if (!m) return;
    if (m.id) meta.set(String(m.id), m);
    if (m.file) meta.set(String(m.file).replace(/^\.?\//, ""), m);
  });
  return meta;
}

function localEntry(path, getFile, meta) {
  const parts = path.split("/");
  const stem = parts.at(-1).replace(/\.glb$/i, "");
  const info =
    meta.get(path) || meta.get(stem) || meta.get(stem.split("_").at(-1));
  const folder = parts.length > 1 ? parts.at(-2) : "";
  const name = cleanName(info?.name || stem);
  return {
    id: `local:${path}`,
    name,
    category: categoryFor(
      info
        ? info.category || `${info.productType || ""} ${info.name || ""}`
        : `${folder} ${name}`,
    ),
    source: /abo/i.test(String(info?.source || "")) ? "abo" : "local",
    file: getFile,
  };
}

export async function scanFolder(handle) {
  let meta = new Map();
  try {
    const indexFile = await (
      await handle.getFileHandle("models.json")
    ).getFile();
    meta = indexMeta(JSON.parse(await indexFile.text()));
  } catch {
    meta = new Map();
  }
  const found = [];
  async function walk(dir, path) {
    for await (const [name, child] of dir.entries()) {
      if (child.kind === "directory") await walk(child, `${path}${name}/`);
      else if (name.toLowerCase().endsWith(".glb"))
        found.push([`${path}${name}`, child]);
    }
  }
  await walk(handle, "");
  return found.map(([path, child]) =>
    localEntry(path, () => child.getFile(), meta),
  );
}

// Fallback for browsers without showDirectoryPicker: files live only in memory
export async function scanFiles(fileList) {
  const files = [...fileList];
  let meta = new Map();
  const indexFile = files.find((file) => file.name === "models.json");
  if (indexFile) {
    try {
      meta = indexMeta(JSON.parse(await indexFile.text()));
    } catch {
      meta = new Map();
    }
  }
  return files
    .filter((file) => file.name.toLowerCase().endsWith(".glb"))
    .map((file) => {
      const path =
        (file.webkitRelativePath || file.name).split("/").slice(1).join("/") ||
        file.name;
      return localEntry(path, async () => file, meta);
    });
}

export async function hasReadPermission(handle, request = false) {
  const options = { mode: "read" };
  if ((await handle.queryPermission(options)) === "granted") return true;
  return request && (await handle.requestPermission(options)) === "granted";
}
