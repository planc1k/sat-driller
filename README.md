# SAT Drill

Drill a College Board question-bank PDF like the real Bluebook app — in your browser, with no server.

**Live:** https://planc1k.github.io/sat-driller/

## How it works

Drop in a question-bank PDF. pdf.js parses it **in your browser** (a 305-page, 16 MB export takes ~3 seconds), and the questions, your drill history and your misses are stored in IndexedDB on your own machine. Nothing is uploaded anywhere.

Pick 10, 20, 40, any number, or everything. Answer the whole module end to end under a timer, submit, then review every miss with the official rationale for **each** choice — not just the right one.

## Features

- Split-pane Bluebook layout: passage left, questions right
- A–D choices with strike-out elimination, flagging, numbered navigator
- Count-up timer, keyboard shortcuts (`A`–`D`, `←` `→`, `F`)
- Two-phase flow: answer everything, then review
- Per-choice explanations, correct/incorrect tags, skill + difficulty on every question
- Drill history in the browser — reopen any past session's misses
- "Drill my misses" pools every question you have got wrong and retires them as you get them right

## Files

| file | role |
|---|---|
| `index.html` | the whole UI and app logic |
| `parser.mjs` | SAT question-bank PDF → structured questions, in the browser |
| `store.mjs` | IndexedDB layer: banks, attempts, missed-question queries |
| `style.css` | Bluebook-style theme |
| `vendor/` | pdf.js build (parsed in a worker) |

Static files only. No build step, no dependencies to install, no backend.
