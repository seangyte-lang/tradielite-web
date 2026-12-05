// TradieLite browser storage. Everything stays on this device, in IndexedDB:
//   "kv"       -> the app data as one JSON string under the key "data"
//   "receipts" -> receipt images/PDFs as Blobs, keyed by file name
// Blazor calls these through JS interop (see Services/Storage.cs).

const DB_NAME = "tradielite";
const DB_VERSION = 1;
let dbPromise = null;

// Free tour: receipts live in this Map instead of IndexedDB and vanish when the tab closes.
let memory = null;
export function useMemoryOnly() { memory = new Map(); }

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        if (!db.objectStoreNames.contains("receipts")) db.createObjectStore("receipts");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadData() {
  if (memory) return null;
  const db = await openDb();
  const t = db.transaction("kv", "readonly");
  const v = await reqToPromise(t.objectStore("kv").get("data"));
  return v ?? null;
}

export async function saveData(json) {
  if (memory) return;
  await tx("kv", "readwrite", s => s.put(json, "data"));
}

// Ask the browser not to clear our data when space runs low. Returns true if granted.
export async function persist() {
  if (memory) return false;
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch { }
  return false;
}

export async function isPersisted() {
  try { return navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false; }
  catch { return false; }
}

// Phone photos are 3-6 MB. Shrink images to 1600px on the long side as JPEG so
// hundreds of receipts fit comfortably. PDFs are kept as they are.
async function shrinkImage(blob) {
  if (!blob.type.startsWith("image/") || typeof createImageBitmap !== "function") return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const max = 1600;
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const out = await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.82));
    return out && out.size < blob.size ? out : blob;
  } catch {
    return blob;
  }
}

// Stores a receipt and returns the key it was saved under.
export async function putReceipt(bytes, contentType, originalName) {
  let blob = new Blob([bytes], { type: contentType || "application/octet-stream" });
  blob = await shrinkImage(blob);
  const ext = blob.type === "image/jpeg" ? ".jpg"
    : blob.type === "application/pdf" ? ".pdf"
    : (originalName && originalName.includes(".") ? originalName.substring(originalName.lastIndexOf(".")).toLowerCase() : "");
  const key = crypto.randomUUID().replaceAll("-", "") + ext;
  if (memory) { memory.set(key, blob); return key; }
  await tx("receipts", "readwrite", s => s.put(blob, key));
  return key;
}

export async function deleteReceipt(key) {
  if (memory) { memory.delete(key); return; }
  await tx("receipts", "readwrite", s => s.delete(key));
}

// Opens a stored receipt in a new tab.
export async function openReceipt(key) {
  const blob = memory ? memory.get(key)
    : await reqToPromise((await openDb()).transaction("receipts", "readonly").objectStore("receipts").get(key));
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// Reads a picked image (e.g. the logo) as a small data: URL, at most `max` px on the long side.
export async function imageToDataUrl(bytes, contentType, max) {
  const blob = new Blob([bytes], { type: contentType });
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

// Backup: one JSON file holding the app data and every receipt (as data: URLs).
export async function buildBackup(dataJson) {
  const db = await openDb();
  const store = db.transaction("receipts", "readonly").objectStore("receipts");
  const keys = await reqToPromise(store.getAllKeys());
  const receipts = {};
  for (const k of keys) {
    const blob = await reqToPromise(db.transaction("receipts", "readonly").objectStore("receipts").get(k));
    if (blob) receipts[k] = await blobToDataUrl(blob);
  }
  return JSON.stringify({ app: "TradieLite", backupVersion: 1, savedAt: new Date().toISOString(), data: JSON.parse(dataJson), receipts });
}

// Restores a backup made by buildBackup. Replaces receipts, returns the app data JSON (or null if not a backup).
export async function restoreBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { return null; }
  if (!b || b.app !== "TradieLite" || !b.data) return null;
  await tx("receipts", "readwrite", s => s.clear());
  for (const [k, dataUrl] of Object.entries(b.receipts || {})) {
    const blob = await (await fetch(dataUrl)).blob();
    await tx("receipts", "readwrite", s => s.put(blob, k));
  }
  return JSON.stringify(b.data);
}

// Hands the user a file to save (CSV export, backup).
export function downloadText(fileName, text, mime) {
  const bom = mime === "text/csv" ? "﻿" : "";
  const blob = new Blob([bom + text], { type: mime + ";charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function printPage() { window.print(); }

// True inside the Windows (Microsoft Store) app, which hosts this web app in WebView2.
export function isWindowsApp() { return !!(window.chrome && window.chrome.webview); }
