/* Node smoke test for Bengali export support (run: node test-bangla.js).
   Stubs just enough DOM to load content.js, then exercises pdfSafe and the
   docx XML generator with Bengali input. */
"use strict";
const fs = require("fs");

function makeEl() {
  return {
    innerHTML: "", style: {}, dataset: {}, title: "", className: "",
    appendChild() {}, remove() {}, addEventListener() {}, setAttribute() {},
    contains() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  };
}

global.window = { addEventListener() {} };
global.location = { hostname: "chatgpt.com" };
global.MutationObserver = class { constructor() {} observe() {} };
global.requestAnimationFrame = () => 0;
global.document = {
  createElement(tag) {
    const e = makeEl();
    if (tag === "canvas") {
      e.width = 0; e.height = 0;
      e.getContext = () => ({
        font: "", fillStyle: "", textBaseline: "",
        measureText: (t) => ({ width: t.length * 10, fontBoundingBoxAscent: 30, fontBoundingBoxDescent: 12 }),
        fillText() {},
      });
      e.toDataURL = () => "data:image/png;base64,TEST";
    }
    return e;
  },
  createTextNode() { return {}; },
  body: makeEl(),
  documentElement: makeEl(),
  addEventListener() {},
  querySelectorAll() { return []; },
};

eval(fs.readFileSync(__dirname + "/content.js", "utf8"));
const dbg = global.window.__aieDebug;

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.log("FAIL  " + name + (detail ? "  -> " + detail : "")); }
}

// --- pdfSafe: Bengali must survive, in both unicode and ASCII-fallback mode
const bn = "বাংলা ভাষা কি? দাম ১০০ টাকা।";
check("pdfSafe keeps Bengali (unicode font on)", dbg.pdfSafe(bn, true) === bn, dbg.pdfSafe(bn, true));
check("pdfSafe keeps Bengali (no unicode font)", dbg.pdfSafe(bn, false) === bn, dbg.pdfSafe(bn, false));
const zw = "ক‍ষ";
check("pdfSafe keeps ZWJ inside Bengali", dbg.pdfSafe(zw, true) === zw);
check("pdfSafe drops ZWJ outside Bengali", dbg.pdfSafe("a‍b", true) === "ab");
check("pdfSafe still drops emoji", dbg.pdfSafe("hi 😀 " + bn, true).indexOf("😀") === -1);
check("pdfSafe still maps symbols", dbg.pdfSafe("x → y", false) === "x -> y");

// --- docx: Bengali text passes through, styles use a Bengali-capable CS font
const blocks = [
  { type: "heading", level: 2, runs: [{ text: "বাংলা শিরোনাম", bold: false, italic: false, code: false }] },
  { type: "para", runs: [{ text: "মোটা", bold: true, italic: false, code: false }, { text: " plain", bold: false, italic: false, code: false }] },
  { type: "table", rows: [["ভাষা", "দেশ"], ["বাংলা", "বাংলাদেশ"]], header: true },
];
const files = dbg.docxPackageFiles(blocks);
const docXml = files["word/document.xml"];
check("docx contains Bengali heading", docXml.indexOf("বাংলা শিরোনাম") !== -1);
check("docx bold run has complex-script bold", docXml.indexOf("<w:b/><w:bCs/>") !== -1);
check("docx table header uses bCs", docXml.indexOf("<w:rPr><w:b/><w:bCs/></w:rPr>") !== -1);
check("docx styles set Nirmala UI for complex scripts", files["word/styles.xml"].indexOf('w:cs="Nirmala UI"') !== -1);

// --- PDF: buildPdf with a stub jsPDF must route Bengali through addImage
const calls = { text: [], images: 0 };
function StubDoc() {
  this.addFileToVFS = () => {}; this.addFont = () => {};
  this.setFont = () => {}; this.setFontSize = () => {};
  this.setTextColor = () => {}; this.setDrawColor = () => {}; this.setFillColor = () => {};
  this.setLineWidth = () => {}; this.setLineCap = () => {}; this.setLineJoin = () => {};
  this.line = () => {}; this.rect = () => {}; this.addPage = () => {};
  this.getTextWidth = (t) => t.length * 5;
  this.splitTextToSize = (t) => [t];
  this.text = (t) => calls.text.push(t);
  this.addImage = () => calls.images++;
  this.save = () => {};
}
global.window.jspdf = { jsPDF: StubDoc };
global.window.__aieFonts = null; // exercise the no-embedded-font path too
dbg.buildPdf([
  { type: "para", runs: [{ text: "Hello বাংলা world", bold: false, italic: false, code: false }] },
  { type: "table", rows: [["ভাষা", "Lang"]], header: true },
  { type: "code", text: "print('বাংলা')" },
]);
check("PDF renders Bengali segments as images", calls.images >= 3, "images=" + calls.images);
check("PDF keeps Latin as real text", calls.text.some((t) => t.indexOf("Hello") !== -1 || t === "Hello"));
check("PDF text calls contain no Bengali", calls.text.every((t) => !/[ঀ-৿]/.test(t)), JSON.stringify(calls.text.filter((t) => /[ঀ-৿]/.test(t))));

process.exit(failed ? 1 : 0);
