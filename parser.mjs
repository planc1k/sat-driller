/**
 * Question-bank PDF parser — browser port.
 *
 * Takes a pdf.js PDFDocumentProxy and rebuilds questions from it. The PDFs
 * College Board exports are shrink-scaled with kerning offsets that pdf.js
 * surfaces as tiny whitespace runs ("cer tain"); those are dropped by width so
 * words rejoin, while genuine word spaces and table-cell gaps survive.
 *
 * Mirrors the Python reference implementation line for line.
 */

const UL_OPEN = "\uE000"; // private-use markers wrapping underlined runs
const UL_CLOSE = "\uE001";
const UL_RE = /[\uE000\uE001]/g;
const plain = (s) => s.replace(UL_RE, "");

const THIN_SPACE_MAX = 1.0; // pdf units: whitespace narrower than this is kerning junk

const STEM_RE =
  /^(which|what|how|why|based on|as used|the student wants|according to|it can most reasonably|which choice|what does|the author|in the text|for the text|the texts|both texts|text 1|text 2)/i;

const HEADER_RE = /^(question|answer|rationale|text\s*[12]|notes|explanation)\s*[:：]?$/i;

const META_RE =
  /^(assessment|test|domain|skill|difficulty|sat\b|reading and writing|craft and structure|information and ideas|standard english|expression of ideas|words in context|text structure|central ideas|command of evidence|cross-text|form.? structure|boundaries|rhetorical synthesis|transitions|domain skill|skill difficulty|hard|medium|easy|\|.*\|?)\b/i;

const META_LINE_RE =
  /^(Assessment|Test|Domain|Skill|Difficulty|SAT\b|Reading and Writing|Math\b|Information and Ideas|Craft and Structure|Standard English)/i;

const STEM_LINE_RE =
  /^(Which|What|How|Why|Based on|As used|The student wants|According to|It can most reasonably|For the text)/i;

const OPT_RE = /^([A-D])\s*[.)]\s+([\s\S]*)$/;
const CHOICE_MARK_RE =
  /Choice\s+([A-D])\s+is\s+(?:the\s+best\s+answer|the\s+correct\s+answer|correct|incorrect|not\s+the\s+best\s+answer|wrong)/gi;
const ANSWER_RE = /Correct\s+Answer\s*:\s*([A-D])/i;
const QID_RE = /Question\s+ID\s*:\s*([0-9a-zA-Z_-]{6,})/i;

const SKILL_RULES = [
  ["Words in Context", ["Words in Context"]],
  ["Text Structure and Purpose", ["Text Structure", "Purpose"]],
  ["Cross-Text Connections", ["Cross-Text"]],
  ["Central Ideas and Details", ["Central Ideas"]],
  ["Command of Evidence", ["Command of Evidence"]],
  ["Inferences", ["Inferences"]],
  ["Rhetorical Synthesis", ["Rhetorical"]],
  ["Transitions", ["Transitions"]],
  ["Boundaries", ["Boundaries"]],
  ["Form, Structure, and Sense", ["Form", "Sense"]],
];
const DOMAIN_RULES = [
  ["Craft and Structure", ["Craft and Structure"]],
  ["Information and Ideas", ["Information and Ideas"]],
  ["Expression of Ideas", ["Expression of Ideas"]],
  ["Standard English Conventions", ["Standard English"]],
];

/* ------------------------------------------------------------------ lines */

function metaLine(text) {
  if (!text || text.length > 300) return false;
  return (
    META_LINE_RE.test(text) ||
    (text.includes("Domain") && text.includes("Skill") && text.includes("Difficulty"))
  );
}
const stemLine = (text) => STEM_LINE_RE.test(text) && text.length < 500;
const tidy = (s) => s.replace(/\s+/g, " ").trim();

/**
 * Underlines in these PDFs are not text: they are thin filled rectangles (~0.75pt
 * tall) drawn just under the baseline. Walk the operator list tracking the CTM
 * and collect every thin, wide rectangle (or stroked horizontal line) in page space.
 */
export async function underlineRects(page, OPS) {
  const ol = await page.getOperatorList();
  const mul = (a, b) => [
    a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
  ];
  const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let lw = 1;
  let pend = [];
  const out = [];
  const keep = (r) => {
    if (r.x1 - r.x0 > 2 && r.y1 - r.y0 <= 1.6) out.push(r);
  };
  for (let k = 0; k < ol.fnArray.length; k++) {
    const f = ol.fnArray[k];
    const a = ol.argsArray[k];
    if (f === OPS.save) stack.push(ctm.slice());
    else if (f === OPS.restore) ctm = stack.pop() || ctm;
    else if (f === OPS.transform) ctm = mul(a, ctm);
    else if (f === OPS.setLineWidth) lw = a[0];
    else if (f === OPS.constructPath) {
      const ops = a[0];
      const co = a[1];
      let ci = 0;
      let cur = null;
      for (const op of ops) {
        if (op === OPS.rectangle) {
          const p = ap(ctm, co[ci], co[ci + 1]);
          const q = ap(ctm, co[ci] + co[ci + 2], co[ci + 1] + co[ci + 3]);
          ci += 4;
          pend.push({ x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]), y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]), stroke: false });
        } else if (op === OPS.moveTo) {
          cur = ap(ctm, co[ci], co[ci + 1]);
          ci += 2;
        } else if (op === OPS.lineTo) {
          const p = ap(ctm, co[ci], co[ci + 1]);
          ci += 2;
          if (cur && Math.abs(cur[1] - p[1]) < 0.3) {
            const t = lw * Math.hypot(ctm[0], ctm[1]);
            pend.push({ x0: Math.min(cur[0], p[0]), x1: Math.max(cur[0], p[0]), y0: p[1] - t / 2, y1: p[1] + t / 2, stroke: true });
          }
          cur = p;
        } else if (op === OPS.curveTo) ci += 6;
        else if (op === OPS.curveTo2 || op === OPS.curveTo3) ci += 4;
      }
    } else if (f === OPS.fill || f === OPS.eoFill || f === OPS.fillStroke || f === OPS.eoFillStroke) {
      pend.forEach(keep);
      pend = [];
    } else if (f === OPS.stroke || f === OPS.closeStroke) {
      pend.filter((r) => r.stroke).forEach(keep);
      pend = [];
    } else if (f === OPS.endPath) pend = [];
  }
  return out;
}

/** Items on one page -> visual lines, kerning junk dropped. */
function pageLines(textContent, ulRects = []) {
  const items = [];
  for (const it of textContent.items) {
    if (!it.str) continue;
    const size = Math.abs(it.transform?.[3] || it.height || 1) || 1;
    const x = it.transform?.[4] ?? 0;
    const y = it.transform?.[5] ?? 0;
    const w = it.width || 0;
    const blank = !it.str.trim();
    if (blank && w < THIN_SPACE_MAX) continue; // kerning offset — word continues
    // a space *inside* an item is a kerning artifact in these exports ("cer tain"):
    // real word spaces always arrive as their own ~2.2pt item
    const s = blank ? " " : it.str.replace(/\s+/g, "");
    if (!s) continue;
    let str = s;
    if (!blank && ulRects.length) {
      // underlined when a thin rect sits just below the baseline and covers most of the item
      const x1w = x + w;
      const hit = ulRects.some((r) => {
        const below = y - r.y1; // gap between baseline and the rule's top edge
        if (below < -size * 0.15 || below > size * 0.45) return false;
        const overlap = Math.min(x1w, r.x1) - Math.max(x, r.x0);
        return overlap > Math.max(w * 0.5, 0.5);
      });
      if (hit) str = UL_OPEN + s + UL_CLOSE;
    }
    items.push({ s: str, x, y, x1: x + (blank ? Math.min(w, 4) : w), size });
  }
  if (!items.length) return [];
  // pdf.js y grows upward: top of page is the largest y, so read descending
  items.sort((a, b) => (Math.round(b.y * 10) / 10) - (Math.round(a.y * 10) / 10) || a.x - b.x);

  const rows = [];
  for (const g of items) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - g.y) < Math.max(1.0, g.size * 1.2)) last.items.push(g);
    else rows.push({ y: g.y, items: [g] });
  }

  const out = [];
  for (const row of rows) {
    // Items sharing a baseline can still belong to two stacked table cells.
    // Cluster by y, then merge clusters only when their x-spans don't collide
    // (so a subscript "3" rejoins "PH", while a wrapped cell stays separate).
    const byY = [];
    for (const c of row.items.slice().sort((a, b) => b.y - a.y)) {
      const last = byY[byY.length - 1];
      if (last && Math.abs(last.y - c.y) < 0.6) last.items.push(c);
      else byY.push({ y: c.y, items: [c] });
    }
    const clusters = [];
    for (const g of byY) {
      const lo = Math.min(...g.items.map((i) => i.x));
      const hi = Math.max(...g.items.map((i) => i.x1));
      const prev = clusters[clusters.length - 1];
      if (prev && hi <= prev.lo + 0.6) {
        prev.items.push(...g.items);
        prev.lo = Math.min(prev.lo, lo);
      } else if (prev && lo >= prev.hi - 0.6) {
        prev.items.push(...g.items);
        prev.hi = Math.max(prev.hi, hi);
      } else {
        clusters.push({ items: g.items.slice(), lo, hi });
      }
    }

    for (const cl of clusters) {
      const sorted = cl.items.sort((a, b) => a.x - b.x);
      let cell = [];
      let prev = null;
      const flush = () => {
        const text = cell.map((c) => c.s).join("").replace(/[ \t]+/g, " ").trim();
        if (text) out.push({ text, x0: cell[0].x, y: row.y, size: cell[0].size });
        cell = [];
      };
      for (const c of sorted) {
        if (prev && c.x - prev.x1 > Math.max(3.0, c.size * 2.2)) flush();
        cell.push(c);
        prev = c;
      }
      flush();
    }
  }
  return out;
}

/** Visual lines -> paragraphs, whole document. */
function linesToParagraphs(allLines) {
  const paras = [];
  for (const { lines } of allLines) {
    if (!lines.length) continue;
    const gaps = [];
    for (let i = 1; i < lines.length; i++) {
      const d = lines[i - 1].y - lines[i].y; // positive: next line sits lower on the page
      if (d > 0 && d < 200) gaps.push(Math.round(d * 100) / 100);
    }
    gaps.sort((a, b) => a - b);
    const pitch = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 14.0;

    let current = [];
    let prevY = null;
    let prevText = "";
    for (const ln of lines) {
      const text = ln.text;
      const pt = plain(text);
      let brk = false;
      if (prevY !== null && prevY - ln.y > pitch * 1.45) brk = true;
      if (metaLine(pt) || metaLine(prevText)) brk = true;
      if (/^Question ID\s*:/i.test(pt) || /^Question ID\s*:/i.test(prevText)) brk = true;
      if (HEADER_RE.test(pt) || HEADER_RE.test(prevText)) brk = true;
      if (/^[A-D]\s*[.)]\s+\S/.test(pt)) brk = true;
      if (pt.startsWith("•") || pt.startsWith("©") || /^(Text|Passage|Notes)\s*[12]?\s*$/.test(pt)) brk = true;
      if (current.length && stemLine(pt) && /[.?!”:]\s*$|______\s*$/.test(plain(current[current.length - 1]))) brk = true;

      if (brk && current.length) {
        paras.push(joinLines(current));
        current = [];
      }
      current.push(text);
      prevY = ln.y;
      prevText = pt;
    }
    if (current.length) paras.push(joinLines(current));
  }
  return paras.map((p) => p.trim()).filter(Boolean);
}

function joinLines(lines) {
  let out = "";
  for (const ln of lines) {
    if (!out) out = ln;
    else if (/[-–—]$/.test(plain(out))) out += ln;
    else out += " " + ln;
  }
  out = out.normalize("NFKC").replace(/\u00ad/g, "");
  out = out.replace(/\s+([,.;:!?])/g, "$1");
  out = out.replace(/\s{2,}/g, " ").trim();
  // fuse adjacent underlined words into one run: "…\uE001 \uE000…" -> "… …"
  return out.replace(/\uE001(\s*)\uE000/g, "$1");
}

/* -------------------------------------------------------------- questions */

function splitMeta(paras) {
  for (let i = 0; i < paras.length; i++) {
    if (/^Question\s*[:：]?$/i.test(paras[i].trim())) return [paras.slice(0, i), paras.slice(i)];
  }
  const meta = [];
  const rest = [];
  let done = false;
  for (const p of paras) {
    if (!done && (metaLine(p) || /^[-–—_ |]+$/.test(p.trim()))) meta.push(p);
    else {
      done = true;
      rest.push(p);
    }
  }
  return [meta, rest];
}

function cleanMeta(paras) {
  const keep = [];
  for (const p of paras) {
    const flat = p.replace(/\|/g, " ").trim();
    if (!flat) continue;
    if (/^[-–—_ |]+$/.test(p)) continue;
    if (QID_RE.test(p) && flat.length < 80) continue;
    if (META_RE.test(flat) && flat.length < 160) continue;
    keep.push(p);
  }
  return keep;
}

function splitSections(paras) {
  const passage = [];
  const options = [];
  const rationale = [];
  let mode = "passage";
  for (const p of paras) {
    const low = p.trim();
    if (/^Question\s*[:：]?$/i.test(low)) { mode = "passage"; continue; }
    if (/^Answer(s)?\s*[:：]?$/i.test(low)) { mode = "options"; continue; }
    if (/^Rationale\s*[:：]?$/i.test(low)) { mode = "rationale"; continue; }
    if (/^Correct\s+Answer/i.test(low)) { mode = "rationale"; rationale.push(low); continue; }
    if (mode === "passage") passage.push(p);
    else if (mode === "options") options.push(p);
    else rationale.push(p);
  }
  return { passage, options, rationale };
}

function splitOptions(p) {
  // "A. one B. two" -> ["A. one ", "B. two"]; a marker only counts at a word start
  const out = [];
  const re = /(^|\s)([A-D])\s*[.)]\s+/g;
  let m;
  let start = null;
  while ((m = re.exec(p))) {
    const idx = m.index + (m[1] ? m[1].length : 0);
    if (start !== null) out.push(p.slice(start, idx));
    start = idx;
    re.lastIndex = Math.max(re.lastIndex, idx + 2);
  }
  if (start !== null) out.push(p.slice(start));
  return out;
}

function parseChoices(optionParas, warnings) {
  const choices = [];
  for (let p of optionParas) {
    p = p.replace(/\s*Correct\s+Answer[\s\S]*$/i, "").trim();
    if (!p) continue;
    const pieces = splitOptions(p);
    for (const raw of pieces) {
      const piece = raw.trim();
      const m = OPT_RE.exec(piece);
      if (m) choices.push({ letter: m[1], text: tidy(m[2]), explanation: "", verdict: "" });
      else if (choices.length) choices[choices.length - 1].text = tidy(choices[choices.length - 1].text + " " + piece);
    }
  }
  const seen = new Map();
  for (const c of choices) if (!seen.has(c.letter)) seen.set(c.letter, c);
  const ordered = "ABCD".split("").filter((l) => seen.has(l)).map((l) => seen.get(l));
  if (ordered.length < 4) warnings.push(`only ${ordered.length} choices found`);
  return ordered;
}

function parseRationale(text, answer) {
  text = text.replace(/^\s*Correct\s+Answer\s*:\s*[A-D]\s*/i, "");
  text = text.replace(/^\s*Rationale\s*/i, "").trim();
  const matches = [...text.matchAll(CHOICE_MARK_RE)];
  const explanations = {};
  const verdicts = {};
  const general = matches.length ? text.slice(0, matches[0].index).trim() : text.trim();
  matches.forEach((m, i) => {
    const letter = m[1];
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    let chunk = text.slice(m.index, end).trim();
    chunk = chunk.replace(/^Choice\s+[A-D]\s+is\s+/i, "");
    if (chunk) chunk = chunk[0].toUpperCase() + chunk.slice(1);
    if (explanations[letter] !== undefined) explanations[letter] += " " + chunk;
    else {
      explanations[letter] = chunk;
      verdicts[letter] = letter === answer ? "correct" : "incorrect";
    }
  });
  return { general, explanations, verdicts };
}

function parseQuestion(qid, paras, index) {
  const q = {
    qid,
    index,
    passage: "",
    stem: "",
    choices: [],
    answer: "",
    rationale: "",
    skill: "",
    domain: "",
    difficulty: "",
    source: "",
    warnings: [],
  };
  const raw = paras.join(" ");
  const [metaParas, body] = splitMeta(paras);
  const metaText = metaParas.join(" ").replace(/\b(Hard|Medium|Easy)\b/gi, " ").replace(/\s{2,}/g, " ").trim();

  for (const [label, tokens] of DOMAIN_RULES)
    if (tokens.every((t) => metaText.toLowerCase().includes(t.toLowerCase()))) { q.domain = label; break; }
  for (const [label, tokens] of SKILL_RULES)
    if (tokens.every((t) => metaText.toLowerCase().includes(t.toLowerCase()))) { q.skill = label; break; }
  const dm = /\b(Hard|Medium|Easy)\b/i.exec(metaParas.join(" ")) || /\b(Hard|Medium|Easy)\b/i.exec(raw);
  q.difficulty = dm ? dm[1][0].toUpperCase() + dm[1].slice(1).toLowerCase() : "";

  const sec = splitSections(cleanMeta(body));
  const pass = sec.passage;
  let stemIdx = null;
  for (let i = pass.length - 1; i >= 0; i--) {
    const p = pass[i].trim();
    if (p.endsWith("?") || (STEM_RE.test(p) && p.length < 400)) { stemIdx = i; break; }
  }
  if (stemIdx === null) stemIdx = pass.length ? pass.length - 1 : 0;
  q.passage = pass.slice(0, stemIdx).join("\n\n").trim();
  q.stem = pass.length ? pass[stemIdx].trim() : "";
  if (!q.passage) q.warnings.push("no passage text");

  q.choices = parseChoices(sec.options, q.warnings);

  const ratText = sec.rationale.join(" ");
  const am = ANSWER_RE.exec(ratText) || ANSWER_RE.exec(raw);
  q.answer = am ? am[1] : "";
  if (!q.answer) q.warnings.push("no correct answer");
  const { general, explanations, verdicts } = parseRationale(ratText, q.answer);
  q.rationale = general;
  for (const c of q.choices) {
    c.explanation = explanations[c.letter] || "";
    c.verdict = verdicts[c.letter] || "";
  }
  const missing = q.choices.filter((c) => !c.explanation).map((c) => c.letter);
  if (missing.length > 1) q.warnings.push(`no per-choice explanation for ${missing.join(",")}`);
  const src = /(©[^.]{0,120})/.exec(q.passage);
  if (src) q.source = src[1].trim();
  return q;
}

/* ------------------------------------------------------------------- api */

/**
 * @param {object} doc pdf.js PDFDocumentProxy
 * @param {(done:number,total:number)=>void} [onProgress]
 * @param {object} [OPS] pdfjsLib.OPS — enables underline detection
 */
export async function parseDocument(doc, onProgress, OPS) {
  const total = doc.numPages;
  const allLines = [];
  for (let i = 1; i <= total; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent({ disableCombineTextItems: true });
    let rects = [];
    if (OPS) {
      try { rects = await underlineRects(page, OPS); } catch { /* underlines are best-effort */ }
    }
    allLines.push({ lines: pageLines(tc, rects) });
    page.cleanup();
    onProgress?.(i, total);
    if (i % 8 === 0) await new Promise((r) => setTimeout(r, 0)); // keep the UI alive
  }

  const paras = linesToParagraphs(allLines);
  const groups = [];
  let curId = null;
  let cur = [];
  for (const p of paras) {
    const m = QID_RE.exec(p);
    if (m && p.trim().indexOf(m[0]) === 0) {
      if (curId) groups.push([curId, cur]);
      curId = m[1];
      cur = [];
      // a QID paragraph may carry the whole metadata table glued on
      const rest = p.trim().slice(m[0].length).trim();
      if (rest) cur.push(rest);
      continue;
    }
    cur.push(p);
  }
  if (curId) groups.push([curId, cur]);

  const questions = [];
  for (const [qid, body] of groups) {
    if (!body.some((x) => OPT_RE.test(x))) continue;
    questions.push(parseQuestion(qid, body, 0));
  }
  questions.forEach((q, i) => (q.index = i + 1));
  return questions;
}

export const __test = { pageLines, linesToParagraphs, parseQuestion, splitMeta, cleanMeta, splitSections, parseChoices };
