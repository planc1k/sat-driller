/**
 * Local store — every byte stays in this browser.
 *
 * Banks (parsed question sets) and drill attempts live in IndexedDB; nothing is
 * uploaded anywhere. pdf.js does the parsing in a worker, so a 16 MB, 305-page
 * export is handled without a server.
 */

import * as pdfjs from "./vendor/pdf.min.mjs";
import { parseDocument } from "./parser.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;

const DB_NAME = "satdrill";
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("banks")) db.createObjectStore("banks", { keyPath: "id" });
      if (!db.objectStoreNames.contains("attempts")) {
        const s = db.createObjectStore("attempts", { keyPath: "id", autoIncrement: true });
        s.createIndex("bankId", "bankId");
        s.createIndex("ts", "ts");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const req = fn(t.objectStore(storeName));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const shortId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

/* ------------------------------------------------------------------ banks */

export async function listBanks() {
  const banks = (await run("banks", "readonly", (s) => s.getAll())) || [];
  const attempts = (await run("attempts", "readonly", (s) => s.getAll())) || [];
  const byBank = new Map();
  for (const a of attempts) {
    const row = byBank.get(a.bankId) || { n: 0, best: 0, last: 0 };
    row.n += 1;
    row.best = Math.max(row.best, a.total ? Math.round((a.correct / a.total) * 100) : 0);
    row.last = Math.max(row.last, a.ts);
    byBank.set(a.bankId, row);
  }
  return banks
    .map((b) => ({
      id: b.id,
      name: b.name,
      count: b.count,
      skills: b.skills || {},
      created: b.created,
      attempts: byBank.get(b.id)?.n || 0,
      best: byBank.get(b.id)?.best || 0,
      last: byBank.get(b.id)?.last || 0,
    }))
    .sort((a, b) => (b.last || b.created) - (a.last || a.created));
}

export async function getBank(id) {
  const bank = await run("banks", "readonly", (s) => s.get(id));
  if (!bank) throw new Error("That set is no longer in this browser's storage.");
  return { bank: { ...bank, questions: undefined }, questions: bank.questions };
}

export async function deleteBank(id) {
  await run("banks", "readwrite", (s) => s.delete(id));
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction("attempts", "readwrite");
    const store = t.objectStore("attempts");
    const req = store.index("bankId").openCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) { cur.delete(); cur.continue(); }
    };
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

export async function importPdf(file, { onProgress } = {}) {
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  let questions;
  try {
    questions = await parseDocument(doc, (d, t) => onProgress?.(d, t), pdfjs.OPS);
  } finally {
    doc.destroy();
  }
  if (!questions.length) throw new Error("No SAT questions found — is this a College Board question-bank export?");

  const skills = {};
  for (const q of questions) skills[q.skill || "Unlabelled"] = (skills[q.skill || "Unlabelled"] || 0) + 1;
  const name = file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim();
  const bank = {
    id: shortId(),
    name,
    count: questions.length,
    skills,
    created: Date.now(),
    source: file.name,
    questions,
  };
  await run("banks", "readwrite", (s) => s.put(bank));
  return {
    bank_id: bank.id,
    name: bank.name,
    count: bank.count,
    skills,
    warnings: questions.filter((q) => q.warnings?.length).length,
  };
}

/* --------------------------------------------------------------- attempts */

export const addAttempt = (rec) => run("attempts", "readwrite", (s) => s.add(rec));

export async function listAttempts(bankId, limit = 50) {
  const all = (await run("attempts", "readonly", (s) => s.getAll())) || [];
  return all
    .filter((a) => !bankId || a.bankId === bankId)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit)
    .map((a) => ({
      id: a.id,
      bankId: a.bankId,
      ts: a.ts,
      total: a.total,
      correct: a.correct,
      seconds: a.seconds,
      missed: (a.detail || []).filter((d) => !d.correct).length,
    }));
}

export async function getAttempt(id) {
  const a = await run("attempts", "readonly", (s) => s.get(Number(id)));
  if (!a) throw new Error("That session is no longer stored.");
  return a;
}

export const deleteAttempt = (id) => run("attempts", "readwrite", (s) => s.delete(Number(id)));

/**
 * Questions to drill: the ones whose *latest* answer was wrong. Getting one
 * right retires it, so the list shrinks as you learn.
 */
export async function missedQids(bankId) {
  const all = (await run("attempts", "readonly", (s) => s.getAll())) || [];
  const latest = new Map();
  for (const a of all.filter((x) => !bankId || x.bankId === bankId)) {
    for (const d of a.detail || []) {
      const prev = latest.get(d.qid);
      if (!prev || a.ts > prev.ts) latest.set(d.qid, { ts: a.ts, correct: d.correct });
    }
  }
  return [...latest.entries()].filter(([, v]) => !v.correct).map(([qid]) => qid);
}

export async function bankStats(bankId) {
  const qids = await missedQids(bankId);
  return { missed: qids.length };
}
