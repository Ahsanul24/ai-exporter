/* AI Chat Exporter — content script (v3)
   Works on ChatGPT, Gemini, and Claude.

   Architecture: instead of exporting the site's raw HTML (fragile: KaTeX
   absolute-positioned markup garbles Word text order; html2canvas cannot
   parse modern oklch() colors so screenshot-PDFs come out blank), we walk
   the selected message ONCE and extract a clean structured model:
     blocks = heading | paragraph | code | list | table | quote | hr
     paragraph/heading content = runs [{text, bold, italic, code}]
   Math (.katex / mjx-container) is converted from its internal raw-LaTeX /
   MathML source into correctly-ordered plain text at extraction time.
   PDF is then rendered natively with jsPDF's text API (real selectable
   text — cannot be blank), and Word from clean generated HTML. Both
   formats share the same content model, so they stay consistent.
   Bengali (বাংলা): jsPDF cannot shape complex scripts, so Bengali segments
   are rendered by the browser onto a hi-res canvas and embedded as inline
   images; Word uses Nirmala UI as the complex-script font. */
(function () {
  "use strict";

  if (window.__aieInjected) return;
  window.__aieInjected = true;

  const VERSION = "3.5.0";

  const HOST = location.hostname;

  const SITE = HOST.includes("chatgpt.com") || HOST.includes("chat.openai.com")
    ? "ChatGPT"
    : HOST.includes("gemini.google.com")
    ? "Gemini"
    : HOST.includes("claude.ai")
    ? "Claude"
    : "AI-Chat";

  console.log("[AI Exporter] v" + VERSION + " active on " + SITE);

  /* =====================================================================
   * 1. AUTO-DETECT the last assistant message
   * =================================================================== */
  const AUTO_SELECTORS = {
    ChatGPT: [
      '[data-message-author-role="assistant"]',
      "article .agent-turn",
    ],
    Claude: [
      '[data-testid="chat-message"][data-is-streaming="false"]',
      ".font-claude-message",
      '[data-testid="chat-message"]',
      ".standard-markdown",
    ],
    Gemini: [
      "message-content",
      ".model-response-text",
      "response-element .markdown",
      "div.markdown",
    ],
    "AI-Chat": [],
  };
  const GENERIC_SELECTORS = [
    ".markdown", ".prose", ".message-content",
    "[class*='markdown']", "[class*='prose']", "[class*='message-content']",
  ];

  function pickLast(selector) {
    try {
      const nodes = document.querySelectorAll(selector);
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i].textContent && nodes[i].textContent.trim().length > 3) return nodes[i];
      }
    } catch (e) { /* invalid selector */ }
    return null;
  }

  function findLastAssistantMessage() {
    for (const sel of AUTO_SELECTORS[SITE] || []) {
      const el = pickLast(sel);
      if (el) return el;
    }
    for (const sel of GENERIC_SELECTORS) {
      const el = pickLast(sel);
      if (el) return el;
    }
    return null;
  }

  /* =====================================================================
   * 2. MATH → plain text (correct left-to-right order)
   * =================================================================== */
  const SUP = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
  const SUP_REV = {};
  Object.keys(SUP).forEach((k) => (SUP_REV[SUP[k]] = k));
  const toSup = (d) => d.split("").map((c) => SUP[c] !== undefined ? SUP[c] : c).join("");
  const wrapIfComplex = (t) => (/^[A-Za-z0-9.\-⁰¹²³⁴⁵⁶⁷⁸⁹\u0370-\u03FF]+$/.test(t) ? t : "(" + t + ")");

  // LaTeX commands → Unicode symbols (Greek letters, operators, arrows)
  const TEX_SYMBOLS = {
    alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
    zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
    lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ", rho: "ρ",
    sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ",
    chi: "χ", psi: "ψ", omega: "ω",
    Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
    Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
    partial: "∂", nabla: "∇", propto: "∝", degree: "°", circ: "°",
    Rightarrow: "⇒", Leftarrow: "⇐", rightarrow: "→", leftarrow: "←", to: "→",
    Leftrightarrow: "⇔", leftrightarrow: "↔", implies: "⇒", iff: "⇔",
    sum: "Σ", prod: "Π", int: "∫", in: "∈", notin: "∉", subset: "⊂",
    cup: "∪", cap: "∩", forall: "∀", exists: "∃", emptyset: "∅",
    ldots: "…", cdots: "…", dots: "…", div: "÷", ast: "*", star: "*",
    times: "×", cdot: "·", approx: "≈", neq: "≠", ne: "≠", leq: "≤", le: "≤",
    geq: "≥", ge: "≥", pm: "±", mp: "∓", infty: "∞",
    prime: "′", angle: "∠", perp: "⊥", parallel: "∥", equiv: "≡", sim: "~",
  };
  // Function-name commands that should keep their name as text
  const TEX_FUNCS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "lim", "max", "min", "sup", "inf", "det", "gcd", "mod", "bmod", "Pr", "arg"]);

  function readBraceGroup(str, i) {
    if (str[i] !== "{") {
      const m = str.slice(i).match(/^([A-Za-z0-9])/);
      return m ? [m[1], i + 1] : ["", i];
    }
    let depth = 0, j = i;
    for (; j < str.length; j++) {
      if (str[j] === "{") depth++;
      else if (str[j] === "}") { depth--; if (depth === 0) { j++; break; } }
    }
    return [str.slice(i + 1, j - 1), j];
  }

  function texToPlainText(tex) {
    if (!tex) return "";
    // Pre-process matrix environments into readable plain text
    function flattenMatrices(str) {
      return str.replace(
        /\\begin\{([bpvVB]?matrix|smallmatrix)\}([\s\S]*?)\\end\{([bpvVB]?matrix|smallmatrix)\}/g,
        (_, _env, body) => {
          const rows = body.split(/\\\\/)
            .map(r => r.split("&").map(c => c.trim()).join(", "))
            .map(r => r.trim()).filter(Boolean);
          return "[" + rows.join("; ") + "]";
        }
      );
    }
    function process(str) {
      str = flattenMatrices(str);
      let out = "";
      for (let i = 0; i < str.length; i++) {
        if (str.startsWith("\\frac", i) || str.startsWith("\\dfrac", i) || str.startsWith("\\tfrac", i)) {
          i += str.startsWith("\\frac", i) ? 5 : 6;
          while (str[i] === " ") i++;
          const [num, ni] = readBraceGroup(str, i);
          i = ni;
          while (str[i] === " ") i++;
          const [den, di] = readBraceGroup(str, i);
          i = di - 1;
          out += wrapIfComplex(process(num).trim()) + "/" + wrapIfComplex(process(den).trim());
        } else if (str.startsWith("\\sqrt", i)) {
          i += 5;
          while (str[i] === " ") i++;
          let root = "";
          if (str[i] === "[") {
            const close = str.indexOf("]", i);
            if (close !== -1) { root = process(str.slice(i + 1, close)).trim(); i = close + 1; }
            while (str[i] === " ") i++;
          }
          const [arg, ai] = readBraceGroup(str, i);
          i = ai - 1;
          out += root + "√(" + process(arg).trim() + ")";
        } else if (str.startsWith("\\boxed", i)) {
          i += 6;
          while (str[i] === " ") i++;
          const [arg, ai] = readBraceGroup(str, i);
          i = ai - 1;
          out += process(arg).trim();
        } else if (str.startsWith("\\text", i) || str.startsWith("\\mathrm", i) || str.startsWith("\\operatorname", i)) {
          const len = str.startsWith("\\text", i) ? 5 : str.startsWith("\\mathrm", i) ? 7 : 13;
          i += len;
          while (str[i] === " ") i++;
          const [arg, ai] = readBraceGroup(str, i);
          i = ai - 1;
          out += arg;
        } else if (str.startsWith("\\left", i)) { i += 4; }
        else if (str.startsWith("\\right", i)) { i += 5; }
        else if (str.startsWith("\\times", i)) { out += "×"; i += 5; }
        else if (str.startsWith("\\cdot", i)) { out += "·"; i += 4; }
        else if (str.startsWith("\\approx", i)) { out += "≈"; i += 6; }
        else if (str.startsWith("\\neq", i)) { out += "≠"; i += 3; }
        else if (str.startsWith("\\leq", i)) { out += "≤"; i += 3; }
        else if (str.startsWith("\\le", i)) { out += "≤"; i += 2; }
        else if (str.startsWith("\\geq", i)) { out += "≥"; i += 3; }
        else if (str.startsWith("\\ge", i)) { out += "≥"; i += 2; }
        else if (str.startsWith("\\pm", i)) { out += "±"; i += 2; }
        else if (str.startsWith("\\infty", i)) { out += "∞"; i += 5; }
        else if (str.startsWith("\\quad", i)) { out += "  "; i += 4; }
        else if (str.startsWith("\\,", i) || str.startsWith("\\;", i) || str.startsWith("\\:", i) || str.startsWith("\\!", i)) { out += " "; i += 1; }
        else if (str[i] === "\\" && str[i + 1] === " ") { out += " "; i += 1; }
        else if (str[i] === "^") {
          i++;
          while (str[i] === " ") i++;
          const [exp, ei] = readBraceGroup(str, i);
          i = ei - 1;
          const t = process(exp).trim();
          out += /^[0-9]+$/.test(t) ? toSup(t) : "^" + (t.length > 1 ? "(" + t + ")" : t);
        } else if (str[i] === "_") {
          i++;
          while (str[i] === " ") i++;
          const [sub, si] = readBraceGroup(str, i);
          i = si - 1;
          out += "_" + process(sub).trim();
        } else if (str[i] === "\\") {
          i++;
          let j = i;
          while (j < str.length && /[a-zA-Z]/.test(str[j])) j++;
          const cmd = str.slice(i, j);
          if (TEX_SYMBOLS[cmd] !== undefined) out += TEX_SYMBOLS[cmd];
          else if (TEX_FUNCS.has(cmd)) out += cmd;
          /* unknown commands (\boxed already handled, \displaystyle, \limits,
             \mathbf, ...) are silently dropped so their NAMES never leak into
             the output as plain text */
          i = j - 1;
        } else if (str[i] === "{" || str[i] === "}") {
          /* drop grouping braces, keep content */
        } else if (str[i] !== " ") {
          /* LaTeX math mode ignores literal spaces — so do we; readable
             spacing around relations is re-added in post-processing below */
          out += str[i];
        }
      }
      return out;
    }
    return process(tex)
      .replace(/\s*([=≥≤≈≠≡→⇒⇔∝<>×÷])\s*/g, " $1 ")
      .replace(/[ \t]+/g, " ")
      .trim();
  }

  function mathMLToText(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent;
    const tag = node.tagName ? node.tagName.toLowerCase() : "";
    const kids = Array.from(node.childNodes || []);
    const c = (n) => mathMLToText(n).trim();
    switch (tag) {
      case "mfrac": return wrapIfComplex(c(kids[0])) + "/" + wrapIfComplex(c(kids[1]));
      case "msup": {
        const e = c(kids[1]);
        return /^[0-9]+$/.test(e) ? c(kids[0]) + toSup(e) : c(kids[0]) + "^" + (e.length > 1 ? "(" + e + ")" : e);
      }
      case "msub": return c(kids[0]) + "_" + c(kids[1]);
      case "msubsup": return c(kids[0]) + "_" + c(kids[1]) + "^" + c(kids[2]);
      case "msqrt": return "√(" + kids.map(c).join("") + ")";
      case "mroot": return c(kids[1]) + "√(" + c(kids[0]) + ")";
      case "mspace": return " ";
      case "mtable": return kids.map(c).join("; ");
      case "mtr": return kids.map(c).join(", ");
      default: return kids.length ? kids.map((k) => mathMLToText(k)).join("") : node.textContent || "";
    }
  }

  function isMathEl(el) {
    const cl = el.classList;
    return (cl && (cl.contains("katex") || cl.contains("katex-display"))) ||
      el.tagName === "MJX-CONTAINER" ||
      (el.tagName === "MATH" && !el.closest(".katex"));
  }

  // Raw LaTeX source of a formula (KaTeX ships it in an <annotation>)
  function mathToTex(el) {
    const scope = el.classList && el.classList.contains("katex") ? el : el;
    const ann = scope.querySelector('annotation[encoding="application/x-tex"]') || scope.querySelector("annotation");
    return ann && ann.textContent ? ann.textContent : null;
  }

  /* ---------------------------------------------------------------------
   * LaTeX → AST (for true 2D math rendering in the PDF: stacked fractions,
   * scaled radicals, raised superscripts, \boxed frames — like KaTeX).
   * Node types:
   *   {t:"seq", items}            ordered horizontal sequence
   *   {t:"var", s}                single-letter variable (rendered italic)
   *   {t:"text", s}               upright text/operators/digits
   *   {t:"frac", num, den}        stacked fraction with rule
   *   {t:"sqrt", arg}             radical with vinculum bar
   *   {t:"scripts", base, sup, sub}
   *   {t:"box", child}            \boxed{} frame
   * ------------------------------------------------------------------- */
  const REL_CHARS = "=≥≤≈≠≡→⇒⇔∝<>×÷";

  function parseTex(tex) {
    const s = tex;
    let i = 0;
    const skipSp = () => { while (s[i] === " ") i++; };

    function symbolNode(ch) {
      if (/[\u03B1-\u03C9]/.test(ch)) return { t: "var", s: ch }; // lowercase Greek: italic
      if (REL_CHARS.includes(ch)) return { t: "text", s: " " + ch + " " };
      return { t: "text", s: ch };
    }

    function parseArg() {
      skipSp();
      if (s[i] === "{") { i++; return parseSeq(true); }
      if (s[i] === "\\") {
        let j = i + 1;
        while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
        const cmd = s.slice(i + 1, j);
        i = j;
        if (TEX_SYMBOLS[cmd] !== undefined) return symbolNode(TEX_SYMBOLS[cmd]);
        if (TEX_FUNCS.has(cmd)) return { t: "text", s: cmd };
        return { t: "text", s: "" };
      }
      const ch = s[i] || "";
      i++;
      return /[A-Za-z]/.test(ch) ? { t: "var", s: ch } : { t: "text", s: ch };
    }

    function parseSeq(stopAtBrace) {
      const items = [];
      while (i < s.length) {
        const ch = s[i];
        if (ch === "}") { i++; if (stopAtBrace) break; continue; }
        if (ch === "{") { i++; items.push(parseSeq(true)); continue; }
        if (ch === " ") { i++; continue; } // math mode ignores spaces
        if (ch === "^" || ch === "_") {
          i++;
          const arg = parseArg();
          let base = items.pop() || { t: "text", s: "" };
          if (base.t !== "scripts") base = { t: "scripts", base, sup: null, sub: null };
          if (ch === "^") base.sup = arg; else base.sub = arg;
          items.push(base);
          continue;
        }
        if (ch === "\\") {
          const nxt = s[i + 1];
          if (nxt === " " || ",;:!".includes(nxt)) { items.push({ t: "text", s: " " }); i += 2; continue; }
          if (nxt === "{" || nxt === "}") { items.push({ t: "text", s: nxt }); i += 2; continue; }
          let j = i + 1;
          while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
          const cmd = s.slice(i + 1, j);
          i = j;
          if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
            const num = parseArg(), den = parseArg();
            items.push({ t: "frac", num, den });
          } else if (cmd === "sqrt") {
            skipSp();
            if (s[i] === "[") { const c = s.indexOf("]", i); if (c !== -1) i = c + 1; }
            items.push({ t: "sqrt", arg: parseArg() });
          } else if (cmd === "boxed") {
            items.push({ t: "box", child: parseArg() });
          } else if (cmd === "begin") {
            // Parse matrix environments: bmatrix, pmatrix, matrix, vmatrix, Vmatrix, Bmatrix, smallmatrix
            skipSp();
            const [envName, ni] = readBraceGroup(s, i);
            i = ni;
            const matrixEnvs = { bmatrix: "[", pmatrix: "(", matrix: "", vmatrix: "|", Vmatrix: "\u2016", Bmatrix: "{", smallmatrix: "" };
            if (matrixEnvs.hasOwnProperty(envName)) {
              const delim = matrixEnvs[envName];
              const endTag = "\\end{" + envName + "}";
              const endIdx = s.indexOf(endTag, i);
              const body = endIdx !== -1 ? s.slice(i, endIdx) : s.slice(i);
              if (endIdx !== -1) i = endIdx + endTag.length;
              else i = s.length;
              // Parse rows (separated by \\) and columns (separated by &)
              const rows = [];
              for (const rowStr of body.split(/\\\\/)) {
                const cols = rowStr.split("&");
                const parsedCols = cols.map(colStr => {
                  const savedI = i;
                  // Use a fresh parse pass for each cell
                  const cellAst = parseTex(colStr.trim());
                  return cellAst;
                });
                if (parsedCols.some(c => c.items && c.items.length)) rows.push(parsedCols);
              }
              if (rows.length) items.push({ t: "matrix", rows, delim });
            } else {
              // Unknown environment — skip to matching \end{envName}
              const endTag2 = "\\end{" + envName + "}";
              const endIdx2 = s.indexOf(endTag2, i);
              if (endIdx2 !== -1) i = endIdx2 + endTag2.length;
            }
          } else if (cmd === "end") {
            // Should have been consumed by \begin handler; skip
            skipSp();
            if (s[i] === "{") { const c = s.indexOf("}", i); if (c !== -1) i = c + 1; }
          } else if (cmd === "text" || cmd === "mathrm" || cmd === "operatorname") {
            skipSp();
            const [str, ni] = readBraceGroup(s, i);
            i = ni;
            items.push({ t: "text", s: str });
          } else if (cmd === "left" || cmd === "right") {
            skipSp();
            const d = s[i];
            if (d === ".") { i++; }
            else if (d === "\\") { items.push({ t: "text", s: s[i + 1] || "" }); i += 2; }
            else if (d) { items.push({ t: "text", s: d }); i++; }
          } else if (cmd === "quad" || cmd === "qquad") {
            items.push({ t: "text", s: "  " });
          } else if (TEX_SYMBOLS[cmd] !== undefined) {
            items.push(symbolNode(TEX_SYMBOLS[cmd]));
          } else if (TEX_FUNCS.has(cmd)) {
            items.push({ t: "text", s: cmd });
          }
          /* unknown commands dropped */
          continue;
        }
        if (/[A-Za-z]/.test(ch)) { items.push({ t: "var", s: ch }); i++; continue; }
        if (REL_CHARS.includes(ch)) { items.push({ t: "text", s: " " + ch + " " }); i++; continue; }
        items.push({ t: "text", s: ch });
        i++;
      }
      return { t: "seq", items };
    }
    return parseSeq(false);
  }

  function mathToText(el) {
    const katex = el.classList && el.classList.contains("katex") ? el : el.querySelector(".katex");
    if (katex) {
      const ann = katex.querySelector('annotation[encoding="application/x-tex"]') || katex.querySelector("annotation");
      if (ann && ann.textContent) return texToPlainText(ann.textContent);
      const vis = katex.querySelector(".katex-html");
      return ((vis || katex).textContent || "").replace(/\s+/g, " ").trim();
    }
    const mathEl = el.tagName === "MATH" ? el : el.querySelector("math");
    if (mathEl) return mathMLToText(mathEl).replace(/\s+/g, " ").trim();
    return (el.textContent || "").replace(/\s+/g, " ").trim();
  }

  /* =====================================================================
   * 3. DOM → structured blocks
   * =================================================================== */
  const JUNK_TAGS = new Set(["BUTTON", "SVG", "INPUT", "TEXTAREA", "SELECT", "STYLE", "SCRIPT", "NOSCRIPT", "IFRAME", "IMG", "VIDEO", "AUDIO", "CANVAS"]);
  const CONTAINER_TAGS = new Set(["DIV", "SECTION", "ARTICLE", "MAIN", "ASIDE", "HEADER", "FOOTER", "SPAN", "FIGURE"]);
  const BLOCKISH_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "UL", "OL", "TABLE", "BLOCKQUOTE", "HR", "DIV", "SECTION", "ARTICLE", "MAIN", "FIGURE"]);

  function isJunk(el) {
    if (JUNK_TAGS.has(el.tagName)) return true;
    const cl = el.classList;
    if (cl && (cl.contains("sr-only") || cl.contains("katex-mathml"))) return true;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true" && !(cl && cl.contains("katex-html"))) return true;
    if (el.getAttribute && el.getAttribute("role") === "button") return true;
    return false;
  }

  function collectRuns(node, style, runs) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        if (child.textContent) runs.push({ text: child.textContent, bold: style.bold, italic: style.italic, code: style.code });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child;
      if (isMathEl(el)) {
        runs.push({ text: " " + mathToText(el) + " ", bold: style.bold, italic: style.italic, code: style.code });
        continue;
      }
      if (isJunk(el)) continue;
      if (el.tagName === "BR") {
        runs.push({ text: "\n", bold: style.bold, italic: style.italic, code: style.code });
        continue;
      }
      const ns = { bold: style.bold, italic: style.italic, code: style.code };
      if (el.tagName === "STRONG" || el.tagName === "B") ns.bold = true;
      if (el.tagName === "EM" || el.tagName === "I") ns.italic = true;
      if (el.tagName === "CODE") ns.code = true;
      collectRuns(el, ns, runs);
    }
  }

  function normalizeRuns(runs) {
    const out = [];
    for (const r of runs) {
      const text = r.text.replace(/[ \t\r\f]+/g, " ");
      if (text === "") continue;
      const bold = !!r.bold, italic = !!r.italic, code = !!r.code;
      const prev = out[out.length - 1];
      if (prev && prev.bold === bold && prev.italic === italic && prev.code === code) prev.text += text;
      else out.push({ text, bold, italic, code });
    }
    // Inline math runs are padded with spaces to avoid gluing to words;
    // remove the padding when it lands directly before punctuation.
    for (const r of out) r.text = r.text.replace(/ +([,.;:!?])/g, "$1");
    if (out.length) {
      out[0].text = out[0].text.replace(/^\s+/, "");
      out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, "");
    }
    return out.filter((r) => r.text.length > 0);
  }

  function runsOf(el) {
    const runs = [];
    collectRuns(el, {}, runs);
    return normalizeRuns(runs);
  }

  function runsText(runs) {
    return runs.map((r) => r.text).join("").trim();
  }

  function extractListItems(listEl, level, ordered, items) {
    let n = 0;
    for (const li of Array.from(listEl.children)) {
      if (li.tagName !== "LI") continue;
      n++;
      const clone = li.cloneNode(true);
      clone.querySelectorAll("ul, ol").forEach((x) => x.remove());
      const runs = runsOf(clone);
      if (runs.length) items.push({ level, ordered, number: n, runs });
      for (const sub of Array.from(li.children)) {
        if (sub.tagName === "UL" || sub.tagName === "OL") {
          extractListItems(sub, level + 1, sub.tagName === "OL", items);
        }
      }
    }
  }

  function cellText(cell) {
    return runsText(runsOf(cell));
  }

  function hasBlockChild(el) {
    for (const c of Array.from(el.children)) {
      if (isJunk(c) || isMathEl(c)) continue;
      if (BLOCKISH_TAGS.has(c.tagName)) return true;
    }
    return false;
  }

  function handleElement(el, blocks, quote) {
    if (isJunk(el)) return;
    const tag = el.tagName;

    if (isMathEl(el)) {
      blocks.push({ type: "para", runs: [{ text: mathToText(el), bold: false, italic: false, code: false }], quote, math: true, tex: mathToTex(el) });
      return;
    }
    if (/^H[1-6]$/.test(tag)) {
      const runs = runsOf(el);
      if (runs.length) blocks.push({ type: "heading", level: parseInt(tag[1], 10), runs, quote });
      return;
    }
    if (tag === "PRE") {
      const codeEl = el.querySelector("code") || el;
      const text = (codeEl.textContent || "").replace(/\n$/, "");
      if (text.trim()) blocks.push({ type: "code", text, quote });
      return;
    }
    if (tag === "UL" || tag === "OL") {
      const items = [];
      extractListItems(el, 0, tag === "OL", items);
      if (items.length) blocks.push({ type: "list", items, quote });
      return;
    }
    if (tag === "TABLE") {
      const rows = [];
      let header = false;
      el.querySelectorAll("tr").forEach((tr) => {
        const cells = Array.from(tr.children).filter((c) => c.tagName === "TD" || c.tagName === "TH");
        if (!cells.length) return;
        if (cells[0].tagName === "TH" && rows.length === 0) header = true;
        rows.push(cells.map(cellText));
      });
      if (rows.length) blocks.push({ type: "table", rows, header, quote });
      return;
    }
    if (tag === "BLOCKQUOTE") {
      const sub = [];
      walkChildren(el, sub, true);
      blocks.push(...sub);
      return;
    }
    if (tag === "HR") {
      blocks.push({ type: "hr", quote });
      return;
    }
    if (tag === "P" || tag === "LI") {
      const runs = runsOf(el);
      if (runs.length) {
        // A paragraph whose entire content is one display-math formula gets
        // centered, matching how the site renders it.
        const disp = el.querySelector(".katex-display, mjx-container[display]");
        const isMathPara = !!disp && runs.length === 1;
        blocks.push({ type: "para", runs, quote, math: isMathPara, tex: isMathPara ? mathToTex(disp) : null });
      }
      return;
    }
    if (CONTAINER_TAGS.has(tag)) {
      if (hasBlockChild(el)) {
        walkChildren(el, blocks, quote);
      } else {
        const runs = runsOf(el);
        if (runs.length) blocks.push({ type: "para", runs, quote });
      }
      return;
    }
    // Unknown element: try recursing, else treat inline content as paragraph
    if (hasBlockChild(el)) walkChildren(el, blocks, quote);
    else {
      const runs = runsOf(el);
      if (runs.length) blocks.push({ type: "para", runs, quote });
    }
  }

  function walkChildren(el, blocks, quote) {
    const inlineBuf = [];
    const flush = () => {
      const runs = normalizeRuns(inlineBuf.splice(0));
      if (runs.length && runsText(runs)) blocks.push({ type: "para", runs, quote });
    };
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) {
        if (child.textContent && child.textContent.trim()) inlineBuf.push({ text: child.textContent });
        continue;
      }
      if (child.nodeType !== 1) continue;
      if (isJunk(child)) continue;
      if (!isMathEl(child) && (BLOCKISH_TAGS.has(child.tagName) || child.tagName === "BLOCKQUOTE" || child.tagName === "HR")) {
        flush();
        handleElement(child, blocks, quote);
      } else if (isMathEl(child) && (child.classList.contains("katex-display") || child.tagName === "MJX-CONTAINER")) {
        flush();
        handleElement(child, blocks, quote);
      } else {
        collectRuns({ childNodes: [child] }, {}, inlineBuf);
      }
    }
    flush();
  }

  function extractBlocks(rootEl) {
    const blocks = [];
    handleElement(rootEl, blocks, false);
    return blocks.filter((b) => b.type === "hr" || b.type === "code" || b.type === "list" || b.type === "table" || (b.runs && runsText(b.runs)));
  }

  /* =====================================================================
   * 4. PDF renderer — jsPDF native text (no screenshots, cannot be blank)
   * =================================================================== */
  // Unicode ranges covered by the embedded subset font (lib/aie-fonts.js):
  // Latin-1, Greek, punctuation, superscripts, number forms, arrows, math ops
  const FONT_RANGES = [[0x20, 0xff], [0x370, 0x3ff], [0x2010, 0x205f], [0x2070, 0x209f], [0x2150, 0x218f], [0x2190, 0x21ff], [0x2200, 0x22ff], [0x2500, 0x25ff]];
  const inFontRange = (cp) => FONT_RANGES.some((r) => cp >= r[0] && cp <= r[1]);

  /* Bengali (বাংলা) support. jsPDF has no complex-script shaping engine, so
     even an embedded Bengali font would render conjuncts (ক্ষ) and pre-base
     matras (কি) wrong. Instead, Bengali segments are drawn by the BROWSER
     onto a high-resolution canvas (Chrome shapes Bangla perfectly) and
     placed into the PDF as inline images at the exact pen position; the
     surrounding Latin text stays real selectable jsPDF text. */
  const BN_RE = new RegExp("[\\u0980-\\u09FF\\u0964\\u0965]"); // Bengali block + danda
  const BN_SEG_SPLIT = new RegExp("([\\u0980-\\u09FF\\u0964\\u0965\\u200C\\u200D]+)"); // odd indices = Bengali (incl. ZWNJ/ZWJ)
  const BN_SCALE = 3; // supersampling factor — keeps print output crisp
  const BN_FONT_STACK = '"Noto Sans Bengali","Nirmala UI","Vrinda","Bangla MN","Kohinoor Bangla",sans-serif';
  const bnMeasureCtx = document.createElement("canvas").getContext("2d");
  const bnImgCache = {};

  function bnFontCss(px, bold, italic) {
    return (italic ? "italic " : "") + (bold ? "600 " : "400 ") + px + "px " + BN_FONT_STACK;
  }

  function bnTextWidth(text, size, bold, italic) {
    bnMeasureCtx.font = bnFontCss(size * BN_SCALE, bold, italic);
    return bnMeasureCtx.measureText(text).width / BN_SCALE;
  }

  function bnRenderImage(text, size, bold, italic, color) {
    const key = size + "|" + (bold ? 1 : 0) + (italic ? 1 : 0) + "|" + color.join() + "|" + text;
    if (bnImgCache[key]) return bnImgCache[key];
    const S = BN_SCALE;
    const font = bnFontCss(size * S, bold, italic);
    bnMeasureCtx.font = font;
    const m = bnMeasureCtx.measureText(text);
    const asc = Math.ceil(m.fontBoundingBoxAscent !== undefined ? m.fontBoundingBoxAscent : size * S);
    const desc = Math.ceil(m.fontBoundingBoxDescent !== undefined ? m.fontBoundingBoxDescent : size * S * 0.35);
    const pad = Math.ceil(size * S * 0.2); // matras can overhang the advance width
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.ceil(m.width) + 2 * pad);
    cv.height = Math.max(1, asc + desc + 2);
    const ctx = cv.getContext("2d");
    ctx.font = font;
    ctx.fillStyle = "rgb(" + color[0] + "," + color[1] + "," + color[2] + ")";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, pad, asc);
    const img = {
      url: cv.toDataURL("image/png"),
      adv: m.width / S,   // pen advance in pt (excludes overhang padding)
      padPt: pad / S,
      wPt: cv.width / S,
      hPt: cv.height / S,
      ascPt: asc / S,
    };
    bnImgCache[key] = img;
    return img;
  }

  function pdfSafe(s, unicodeOK) {
    if (!unicodeOK) {
      s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => "^" + m.split("").map((c) => SUP_REV[c]).join(""));
    }
    const map = {
      "≥": ">=", "≤": "<=", "≈": "~", "≠": "!=", "√": "sqrt", "∞": "inf",
      "−": "-", "–": "-", "—": "-", "•": "-", "·": "*", "∗": "*",
      "π": "pi", "Δ": "Delta", "Σ": "Sum", "Ω": "Ohm", "μ": "u", "θ": "theta",
      "α": "alpha", "β": "beta", "γ": "gamma", "λ": "lambda", "σ": "sigma",
      "→": "->", "←": "<-", "⇒": "=>", "⇐": "<=", "↔": "<->",
      "\u201C": '"', "\u201D": '"', "\u2018": "'", "\u2019": "'", "…": "...",
      "\u00A0": " ",
    };
    const hasBengali = BN_RE.test(s);
    let out = "";
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (ch === "\n" || cp <= 255) out += ch;
      // Bengali passes through: it is rendered via the canvas path, not the
      // embedded font (which has no Bengali glyphs and no shaping engine).
      else if ((cp >= 0x0980 && cp <= 0x09ff) || cp === 0x0964 || cp === 0x0965) out += ch;
      else if (hasBengali && (cp === 0x200c || cp === 0x200d)) out += ch; // ZWNJ/ZWJ shape conjuncts
      else if (unicodeOK && inFontRange(cp)) out += ch;
      else if (map[ch] !== undefined) out += map[ch];
      /* silently drop anything the font can't render (emoji, etc.) */
    }
    return out;
  }

  function buildPdf(blocks) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF("p", "pt", "a4");
    const PW = 595.28, PH = 841.89, M = 50, maxW = PW - 2 * M;
    let y = M;

    // Embed the bundled Unicode font (Greek, √, ≥, superscripts, arrows…).
    // Falls back to helvetica + ASCII substitution if the font lib is absent.
    let TEXT_FONT = "helvetica";
    let CODE_FONT = "courier";
    let UNI = false;
    let UNI_CODE = false;
    try {
      const f = window.__aieFonts;
      if (f && f.regular) {
        doc.addFileToVFS("AIESans.ttf", f.regular);
        doc.addFont("AIESans.ttf", "AIESans", "normal");
        doc.addFileToVFS("AIESans-Bold.ttf", f.bold);
        doc.addFont("AIESans-Bold.ttf", "AIESans", "bold");
        doc.addFileToVFS("AIESans-Italic.ttf", f.italic);
        doc.addFont("AIESans-Italic.ttf", "AIESans", "italic");
        doc.addFileToVFS("AIESans-BoldItalic.ttf", f.boldItalic);
        doc.addFont("AIESans-BoldItalic.ttf", "AIESans", "bolditalic");
        TEXT_FONT = "AIESans";
        UNI = true;
      }
      if (f && f.mono) {
        doc.addFileToVFS("AIEMono.ttf", f.mono);
        doc.addFont("AIEMono.ttf", "AIEMono", "normal");
        doc.addFileToVFS("AIEMono-Bold.ttf", f.monoBold);
        doc.addFont("AIEMono-Bold.ttf", "AIEMono", "bold");
        CODE_FONT = "AIEMono";
        UNI_CODE = true; // box-drawing chars in diagrams render correctly
      }
    } catch (e) {
      console.warn("[AI Exporter] Unicode font unavailable, using ASCII fallback:", e);
    }

    const need = (h) => {
      if (y + h > PH - M) {
        doc.addPage();
        y = M;
      }
    };

    const setRunFont = (r, size, forceBold) => {
      const bold = forceBold || r.bold;
      if (r.code) {
        // mono font ships only normal/bold styles
        doc.setFont(CODE_FONT, bold ? "bold" : "normal");
      } else {
        doc.setFont(TEXT_FONT, bold && r.italic ? "bolditalic" : bold ? "bold" : r.italic ? "italic" : "normal");
      }
      doc.setFontSize(size);
    };

    /* -------------------------------------------------------------------
     * Mixed Latin/Bengali helpers. Bengali segments are measured and drawn
     * via the browser canvas (bnRenderImage); everything else stays native
     * jsPDF text. Caller must set the desired jsPDF font/size first, since
     * the Latin parts use doc.getTextWidth / doc.text directly.
     * ----------------------------------------------------------------- */
    function mixedWidth(t, size, bold, italic) {
      if (!BN_RE.test(t)) return doc.getTextWidth(t);
      const segs = t.split(BN_SEG_SPLIT);
      let w = 0;
      for (let i = 0; i < segs.length; i++) {
        if (!segs[i]) continue;
        w += i % 2 ? bnTextWidth(segs[i], size, bold, italic) : doc.getTextWidth(segs[i]);
      }
      return w;
    }

    function drawMixed(t, x, baseY, size, o) {
      o = o || {};
      if (!BN_RE.test(t)) {
        doc.text(t, x, baseY);
        return doc.getTextWidth(t);
      }
      const color = o.color || [26, 26, 26];
      const segs = t.split(BN_SEG_SPLIT);
      let cx = x;
      for (let i = 0; i < segs.length; i++) {
        if (!segs[i]) continue;
        if (i % 2) {
          const img = bnRenderImage(segs[i], size, !!o.bold, !!o.italic, color);
          doc.addImage(img.url, "PNG", cx - img.padPt, baseY - img.ascPt, img.wPt, img.hPt);
          cx += img.adv;
        } else {
          doc.text(segs[i], cx, baseY);
          cx += doc.getTextWidth(segs[i]);
        }
      }
      return cx - x;
    }

    // splitTextToSize replacement that measures Bengali correctly
    function wrapMixed(t, availW, size, bold, italic) {
      if (!BN_RE.test(t)) return doc.splitTextToSize(t === "" ? " " : t, availW);
      const lines = [];
      let line = "", lineW = 0;
      for (const tk of t.split(/(\s+)/)) {
        if (!tk) continue;
        const w = mixedWidth(tk, size, bold, italic);
        if (line && lineW + w > availW && !/^\s+$/.test(tk)) {
          lines.push(line.replace(/\s+$/, ""));
          line = "";
          lineW = 0;
        }
        if (!line && /^\s+$/.test(tk)) continue;
        line += tk;
        lineW += w;
      }
      if (line.trim() || !lines.length) lines.push(line || " ");
      return lines;
    }

    /* -------------------------------------------------------------------
     * 2D math engine: renders the LaTeX AST with stacked fractions, scaled
     * radicals with vinculum bars, raised/lowered scripts, and \boxed
     * frames — visually matching KaTeX display math.
     * Coordinates: (x, y) = left edge at the BASELINE. Every node reports
     * {w, h, d}: width, height above baseline, depth below baseline.
     * ----------------------------------------------------------------- */
    const setMathFont = (n, size) => {
      doc.setFont(TEXT_FONT, n.t === "var" ? "italic" : "normal");
      doc.setFontSize(size);
    };

    // Compute per-column widths and per-row heights/depths for a matrix node
    function mMatrixLayout(n, size) {
      const numCols = Math.max(...n.rows.map(r => r.length));
      const colW = new Array(numCols).fill(0);
      const rowH = [], rowD = [];
      for (const row of n.rows) {
        let rh = size * 0.72, rd = size * 0.22;
        for (let c = 0; c < numCols; c++) {
          const cell = row[c];
          if (!cell) continue;
          const m = mMeasure(cell, size);
          if (m.w > colW[c]) colW[c] = m.w;
          if (m.h > rh) rh = m.h;
          if (m.d > rd) rd = m.d;
        }
        rowH.push(rh); rowD.push(rd);
      }
      return { colW, rowH, rowD };
    }

    function mMeasure(n, size) {
      switch (n.t) {
        case "seq": {
          let w = 0, h = size * 0.72, d = size * 0.22;
          for (const it of n.items) {
            const m = mMeasure(it, size);
            w += m.w;
            if (m.h > h) h = m.h;
            if (m.d > d) d = m.d;
          }
          return { w, h, d };
        }
        case "var":
        case "text": {
          setMathFont(n, size);
          return { w: mixedWidth(pdfSafe(n.s, UNI), size, false, n.t === "var"), h: size * 0.72, d: size * 0.22 };
        }
        case "frac": {
          const mn = mMeasure(n.num, size), md = mMeasure(n.den, size);
          const axis = size * 0.31, gap = size * 0.18;
          return {
            w: Math.max(mn.w, md.w) + size * 0.5,
            h: axis + gap + mn.d + mn.h,
            d: gap + md.h + md.d - axis,
          };
        }
        case "sqrt": {
          const m = mMeasure(n.arg, size);
          const H = m.h + m.d + 4;
          const rw = Math.max(size * 0.55, H * 0.28);
          return { w: rw + m.w + 4, h: m.h + 4.5, d: m.d + 1 };
        }
        case "scripts": {
          const mb = mMeasure(n.base, size);
          const ss = size * 0.62;
          let w = mb.w, h = mb.h, d = mb.d, sw = 0;
          if (n.sup) {
            const ms = mMeasure(n.sup, ss);
            if (ms.w > sw) sw = ms.w;
            const hh = size * 0.42 + ms.h;
            if (hh > h) h = hh;
          }
          if (n.sub) {
            const ms = mMeasure(n.sub, ss);
            if (ms.w > sw) sw = ms.w;
            const dd = size * 0.2 + ms.d;
            if (dd > d) d = dd;
          }
          return { w: w + sw + 0.5, h, d };
        }
        case "box": {
          const m = mMeasure(n.child, size);
          return { w: m.w + 14, h: m.h + 8, d: m.d + 8 };
        }
        case "matrix": {
          const layout = mMatrixLayout(n, size);
          const colGap = size * 0.8, rowGap = size * 0.4;
          const innerW = layout.colW.reduce((a, b) => a + b, 0) + Math.max(0, layout.colW.length - 1) * colGap;
          const innerH = layout.rowH.reduce((a, b) => a + b, 0) + layout.rowD.reduce((a, b) => a + b, 0) + Math.max(0, n.rows.length - 1) * rowGap;
          const bracketW = n.delim ? size * 0.45 : 0;
          const totalW = innerW + 2 * bracketW + 2 * size * 0.15;
          const totalH = innerH + size * 0.3; // top/bottom padding
          return { w: totalW, h: totalH / 2 + size * 0.1, d: totalH / 2 - size * 0.1 };
        }
        default:
          return { w: 0, h: 0, d: 0 };
      }
    }

    // Draw a matrix bracket ([ or ( etc.) at position (bx, topY) spanning height H
    function drawBracket(delim, bx, topY, H, lw, isLeft) {
      const arm = Math.max(lw * 2, H * 0.08);
      doc.setLineWidth(lw);
      if (delim === "[" || delim === "{") {
        // Square bracket: three-sided
        const ex = isLeft ? bx + arm : bx - arm;
        doc.line(bx, topY, ex, topY);
        doc.line(bx, topY, bx, topY + H);
        doc.line(bx, topY + H, ex, topY + H);
      } else if (delim === "(") {
        // Curved paren approximation via lines
        doc.line(bx, topY, bx + (isLeft ? arm : -arm), topY + H * 0.15);
        doc.line(bx + (isLeft ? arm : -arm), topY + H * 0.15, bx + (isLeft ? arm * 0.3 : -arm * 0.3), topY + H / 2);
        doc.line(bx + (isLeft ? arm * 0.3 : -arm * 0.3), topY + H / 2, bx + (isLeft ? arm : -arm), topY + H * 0.85);
        doc.line(bx + (isLeft ? arm : -arm), topY + H * 0.85, bx, topY + H);
      } else if (delim === "|" || delim === "\u2016") {
        doc.line(bx, topY, bx, topY + H);
        if (delim === "\u2016") doc.line(bx + (isLeft ? 2 : -2), topY, bx + (isLeft ? 2 : -2), topY + H);
      }
    }

    function mDraw(n, x, y0, size) {
      switch (n.t) {
        case "seq": {
          let cx = x;
          for (const it of n.items) cx += mDraw(it, cx, y0, size);
          return cx - x;
        }
        case "var":
        case "text": {
          setMathFont(n, size);
          const t = pdfSafe(n.s, UNI);
          return drawMixed(t, x, y0, size, { italic: n.t === "var" });
        }
        case "frac": {
          const m = mMeasure(n, size);
          const mn = mMeasure(n.num, size), md = mMeasure(n.den, size);
          const axis = size * 0.31, gap = size * 0.18;
          const lineY = y0 - axis;
          doc.setLineWidth(Math.max(0.7, size * 0.045));
          doc.line(x + 1.5, lineY, x + m.w - 1.5, lineY);
          mDraw(n.num, x + (m.w - mn.w) / 2, lineY - gap - mn.d, size);
          mDraw(n.den, x + (m.w - md.w) / 2, lineY + gap + md.h, size);
          return m.w;
        }
        case "sqrt": {
          const m = mMeasure(n.arg, size);
          const H = m.h + m.d + 4;
          const rw = Math.max(size * 0.55, H * 0.28);
          const yTop = y0 - m.h - 3;
          const yBot = y0 + m.d + 1;
          // One continuous stroke: hook → thick down-stroke → up-stroke →
          // vinculum bar. Shared endpoints + round joins = no visible seam,
          // so the bar cannot read as a detached "divide" line.
          const A = [x, yBot - H * 0.34];
          const B = [x + rw * 0.3, yBot - H * 0.42];
          const C = [x + rw * 0.55, yBot];
          const D = [x + rw, yTop];
          const E = [x + rw + m.w + 3, yTop];
          const rule = Math.max(0.7, size * 0.05);
          try { doc.setLineCap("round"); doc.setLineJoin("round"); } catch (e) {}
          doc.setLineWidth(rule);
          doc.line(A[0], A[1], B[0], B[1]);
          doc.setLineWidth(rule * 2.1); // heavy descending stroke, like KaTeX
          doc.line(B[0], B[1], C[0], C[1]);
          doc.setLineWidth(rule * 1.15);
          doc.line(C[0], C[1], D[0], D[1]);
          doc.setLineWidth(rule);
          doc.line(D[0], D[1], E[0], E[1]);
          mDraw(n.arg, x + rw + 1.5, y0, size);
          return rw + m.w + 4;
        }
        case "scripts": {
          const mb = mMeasure(n.base, size);
          const ss = size * 0.62;
          let w = mDraw(n.base, x, y0, size);
          let sw = 0;
          if (n.sup) sw = Math.max(sw, mDraw(n.sup, x + mb.w + 0.5, y0 - size * 0.42, ss));
          if (n.sub) sw = Math.max(sw, mDraw(n.sub, x + mb.w + 0.5, y0 + size * 0.2, ss));
          return w + sw + 0.5;
        }
        case "box": {
          const m = mMeasure(n, size);
          const mc = mMeasure(n.child, size);
          doc.setLineWidth(0.8);
          doc.rect(x + 1, y0 - m.h + 1, m.w - 2, m.h + m.d - 2);
          mDraw(n.child, x + 7, y0, size);
          return m.w;
        }
        case "matrix": {
          const m = mMeasure(n, size);
          const layout = mMatrixLayout(n, size);
          const colGap = size * 0.8, rowGap = size * 0.4;
          const bracketW = n.delim ? size * 0.45 : 0;
          const padX = size * 0.15;
          const innerX = x + bracketW + padX;
          const totalH = m.h + m.d;
          const topY = y0 - m.h;

          // Draw brackets
          if (n.delim) {
            const lw = Math.max(0.8, size * 0.06);
            const closingDelim = n.delim === "(" ? ")" : n.delim === "{" ? "}" : n.delim;
            drawBracket(n.delim, x + bracketW * 0.15, topY, totalH, lw, true);
            drawBracket(closingDelim, x + m.w - bracketW * 0.15, topY, totalH, lw, false);
          }

          // Draw cells
          let curY = topY + size * 0.15;
          for (let r = 0; r < n.rows.length; r++) {
            const rh = layout.rowH[r], rd = layout.rowD[r];
            const cellBaseline = curY + rh;
            let curX = innerX;
            for (let c = 0; c < n.rows[r].length; c++) {
              const cell = n.rows[r][c];
              const cw = layout.colW[c];
              if (cell) {
                const cm = mMeasure(cell, size);
                // Center each cell horizontally within its column
                mDraw(cell, curX + (cw - cm.w) / 2, cellBaseline, size);
              }
              curX += cw + colGap;
            }
            curY += rh + rd + rowGap;
          }
          return m.w;
        }
        default:
          return 0;
      }
    }

    // Renders one display equation centered, 2D. Returns false to signal the
    // caller to fall back to linear text (parse failure / too wide / no font).
    function writeDisplayMath(tex) {
      if (!UNI || !tex) return false;
      try {
        const ast = parseTex(tex);
        if (!ast.items.length) return false;
        let size = 13;
        let m = mMeasure(ast, size);
        if (m.w > maxW) {
          size = Math.max(8, size * (maxW / m.w));
          m = mMeasure(ast, size);
        }
        if (m.w > maxW) return false;
        const H = m.h + m.d + 12;
        need(H);
        doc.setTextColor(26, 26, 26);
        doc.setDrawColor(26, 26, 26);
        mDraw(ast, M + (maxW - m.w) / 2, y + 6 + m.h, size);
        doc.setLineWidth(0.5);
        y += H;
        return true;
      } catch (e) {
        console.warn("[AI Exporter] 2D math fallback:", e);
        return false;
      }
    }

    function writeRuns(runs, size, opts) {
      const o = opts || {};
      const indent = o.indent || 0;
      const hang = o.hang || 0;
      const color = o.color || [26, 26, 26];
      const lh = size * 1.45;
      doc.setTextColor(color[0], color[1], color[2]);

      // Centered mode (display math): if the whole content fits one line,
      // render it centered; otherwise fall through to normal wrapping.
      if (o.center) {
        let total = 0;
        const segs = [];
        for (const r of runs) {
          setRunFont(r, size, o.forceBold);
          const t = pdfSafe(r.text.replace(/\n/g, " "), r.code ? UNI_CODE : UNI);
          const w = mixedWidth(t, size, o.forceBold || r.bold, r.italic);
          segs.push([r, t, w]);
          total += w;
        }
        if (total <= maxW) {
          need(lh);
          let cx = M + (maxW - total) / 2;
          for (const seg of segs) {
            setRunFont(seg[0], size, o.forceBold);
            drawMixed(seg[1], cx, y + size, size, { bold: o.forceBold || seg[0].bold, italic: seg[0].italic, color });
            cx += seg[2];
          }
          y += lh;
          return false;
        }
      }

      let x = M + indent;
      let first = true;
      let lineHasContent = false;
      need(lh);
      const newline = () => {
        y += lh;
        need(lh);
        x = M + indent + hang;
        lineHasContent = false;
      };
      for (const r of runs) {
        setRunFont(r, size, o.forceBold);
        const rBold = !!(o.forceBold || r.bold);
        const parts = pdfSafe(r.text, r.code ? UNI_CODE : UNI).split(/(\s+|\n)/);
        for (const p of parts) {
          if (!p) continue;
          if (p === "\n") { newline(); continue; }
          const w = mixedWidth(p, size, rBold, r.italic);
          if (/^\s+$/.test(p)) {
            if (lineHasContent && x + w <= M + maxW) { x += w; }
            continue;
          }
          if (x + w > M + maxW && lineHasContent) newline();
          drawMixed(p, x, y + size, size, { bold: rBold, italic: r.italic, color });
          x += w;
          lineHasContent = true;
          first = false;
        }
      }
      y += lh;
      return first; /* true if nothing was written */
    }

    function writeCode(text) {
      let size = 9.5;
      const pad = 8;
      doc.setFont(CODE_FONT, "normal");
      doc.setFontSize(size);
      const clean = pdfSafe(text, UNI_CODE).replace(/\t/g, "    ");
      const raw = clean.split("\n");
      // ASCII-art diagrams break if wrapped: shrink the font so the widest
      // line fits instead of wrapping (down to a readable minimum).
      let widest = 0;
      raw.forEach((l) => {
        const w = mixedWidth(l === "" ? " " : l, size, false, false);
        if (w > widest) widest = w;
      });
      const avail = maxW - 2 * pad;
      if (widest > avail) {
        size = Math.max(6, size * (avail / widest));
        doc.setFontSize(size);
      }
      const lh = size * 1.45;
      const lines = [];
      raw.forEach((l) => {
        const wrapped = wrapMixed(l === "" ? " " : l, avail, size, false, false);
        wrapped.forEach((w) => lines.push(w));
      });
      y += 4;
      for (const line of lines) {
        need(lh + 2);
        doc.setFillColor(244, 244, 245);
        doc.rect(M, y, maxW, lh, "F");
        doc.setTextColor(31, 41, 55);
        drawMixed(line, M + pad, y + size, size, { color: [31, 41, 55] });
        y += lh;
      }
      y += 10;
      doc.setTextColor(26, 26, 26);
    }

    function writeTable(rows, header) {
      const size = 10, lh = size * 1.4, pad = 5;
      const cols = Math.max(...rows.map((r) => r.length));
      const colW = maxW / cols;
      doc.setFontSize(size);
      rows.forEach((row, ri) => {
        const isHead = header && ri === 0;
        doc.setFont(TEXT_FONT, isHead ? "bold" : "normal");
        const cellLines = [];
        let maxLines = 1;
        for (let c = 0; c < cols; c++) {
          const t = pdfSafe(row[c] || "", UNI);
          const wrapped = wrapMixed(t === "" ? " " : t, colW - 2 * pad, size, isHead, false);
          cellLines.push(wrapped);
          if (wrapped.length > maxLines) maxLines = wrapped.length;
        }
        const rowH = maxLines * lh + 2 * pad;
        need(rowH);
        doc.setDrawColor(190, 190, 190);
        if (isHead) {
          doc.setFillColor(243, 244, 246);
          doc.rect(M, y, maxW, rowH, "F");
        }
        for (let c = 0; c < cols; c++) {
          doc.rect(M + c * colW, y, colW, rowH);
          doc.setTextColor(26, 26, 26);
          cellLines[c].forEach((line, li) => {
            drawMixed(line, M + c * colW + pad, y + pad + size + li * lh - 2, size, { bold: isHead });
          });
        }
        y += rowH;
      });
      y += 10;
    }

    const HEADING_SIZES = { 1: 20, 2: 17, 3: 14.5, 4: 13, 5: 12.5, 6: 12 };

    for (const b of blocks) {
      const quoteIndent = b.quote ? 14 : 0;
      const quoteStart = y;
      if (b.type === "heading") {
        y += 8;
        writeRuns(b.runs, HEADING_SIZES[b.level] || 13, { forceBold: true, indent: quoteIndent });
        y += 2;
      } else if (b.type === "para") {
        // Bold-only paragraphs are pseudo-headings in AI chat markdown
        const allBold = b.runs.length && b.runs.every((r) => r.bold || !r.text.trim());
        if (b.math) {
          if (!writeDisplayMath(b.tex)) {
            y += 5;
            writeRuns(b.runs, 12, { center: true, indent: quoteIndent });
            y += 5;
          }
        } else if (allBold) {
          y += 6;
          writeRuns(b.runs, 12.5, { forceBold: true, indent: quoteIndent });
        } else {
          writeRuns(b.runs, 11, { indent: quoteIndent, color: b.quote ? [90, 90, 90] : undefined });
          y += 3;
        }
      } else if (b.type === "code") {
        writeCode(b.text);
      } else if (b.type === "list") {
        for (const item of b.items) {
          const bullet = item.ordered ? item.number + ". " : "- ";
          const runs = [{ text: bullet, bold: false, italic: false, code: false }].concat(item.runs);
          doc.setFont(TEXT_FONT, "normal");
          doc.setFontSize(11);
          const hang = doc.getTextWidth(bullet);
          writeRuns(runs, 11, { indent: quoteIndent + 10 + item.level * 16, hang });
        }
        y += 4;
      } else if (b.type === "table") {
        writeTable(b.rows, b.header);
      } else if (b.type === "hr") {
        need(16);
        doc.setDrawColor(215, 215, 215);
        doc.line(M, y + 8, M + maxW, y + 8);
        y += 16;
      }
      if (b.quote && y > quoteStart) {
        doc.setDrawColor(200, 200, 200);
        doc.setLineWidth(2.5);
        doc.line(M + 3, quoteStart + 3, M + 3, y - 4);
        doc.setLineWidth(0.5);
      }
    }
    return doc;
  }

  /* =====================================================================
   * 5. Word (.docx) renderer — native OOXML generated directly (no HTML
   * conversion). Display math becomes real Word equations (OMML): stacked
   * fractions, radicals, scripts, boxed frames — rendered and editable by
   * Word's own math engine, matching the 2D PDF output.
   * =================================================================== */
  function xesc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function omlRun(text, upright) {
    if (text === "") return "";
    return "<m:r>" + (upright ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : "") +
      '<m:t xml:space="preserve">' + xesc(text) + "</m:t></m:r>";
  }

  // LaTeX AST → OMML (Office Math Markup Language)
  function astToOmml(n) {
    switch (n.t) {
      case "seq":
        return n.items.map(astToOmml).join("");
      case "var":
        return omlRun(n.s, false);
      case "text":
        return omlRun(n.s, true);
      case "frac":
        return "<m:f><m:num>" + astToOmml(n.num) + "</m:num><m:den>" + astToOmml(n.den) + "</m:den></m:f>";
      case "sqrt":
        return '<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>' + astToOmml(n.arg) + "</m:e></m:rad>";
      case "scripts": {
        const base = "<m:e>" + astToOmml(n.base) + "</m:e>";
        if (n.sup && n.sub) return "<m:sSubSup>" + base + "<m:sub>" + astToOmml(n.sub) + "</m:sub><m:sup>" + astToOmml(n.sup) + "</m:sup></m:sSubSup>";
        if (n.sup) return "<m:sSup>" + base + "<m:sup>" + astToOmml(n.sup) + "</m:sup></m:sSup>";
        if (n.sub) return "<m:sSub>" + base + "<m:sub>" + astToOmml(n.sub) + "</m:sub></m:sSub>";
        return astToOmml(n.base);
      }
      case "box":
        return "<m:borderBox><m:e>" + astToOmml(n.child) + "</m:e></m:borderBox>";
      case "matrix": {
        // OMML matrix: <m:m> with bracket properties and rows/cols
        const delimChar = n.delim || "";
        const closingDelim = delimChar === "(" ? ")" : delimChar === "{" ? "}" : delimChar === "[" ? "]" : delimChar === "|" ? "|" : delimChar === "\u2016" ? "\u2016" : "";
        const begChr = xesc(delimChar);
        const endChr = xesc(closingDelim);
        const numCols = Math.max(...n.rows.map(r => r.length));
        // Column spacing rules (one per column)
        const colRules = Array.from({ length: numCols }, (_, ci) =>
          '<m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="center"/></m:mcPr></m:mc>'
        ).join("");
        let mml = '<m:m><m:mPr>';
        if (delimChar) {
          mml += '<m:mcs>' + colRules + '</m:mcs>';
          mml += '<m:begChr m:val="' + begChr + '"/><m:endChr m:val="' + endChr + '"/>';
        } else {
          mml += '<m:mcs>' + colRules + '</m:mcs>';
        }
        mml += '</m:mPr>';
        for (const row of n.rows) {
          mml += '<m:mr>';
          for (let c = 0; c < numCols; c++) {
            const cell = row[c];
            mml += '<m:e>' + (cell ? astToOmml(cell) : '') + '</m:e>';
          }
          mml += '</m:mr>';
        }
        mml += '</m:m>';
        return mml;
      }
      default:
        return "";
    }
  }

  function docxRuns(runs, opts) {
    const o = opts || {};
    return runs.map((r) => {
      const props = [];
      // Complex-script twins (bCs/iCs) so Bengali text is bolded/italicized too
      if (o.forceBold || r.bold) props.push("<w:b/><w:bCs/>");
      if (r.italic) props.push("<w:i/><w:iCs/>");
      if (r.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Nirmala UI"/><w:shd w:val="clear" w:fill="F4F4F5"/>');
      if (o.size) props.push('<w:sz w:val="' + o.size + '"/><w:szCs w:val="' + o.size + '"/>');
      if (o.color) props.push('<w:color w:val="' + o.color + '"/>');
      const rPr = props.length ? "<w:rPr>" + props.join("") + "</w:rPr>" : "";
      const text = r.text.split("\n").map((seg) => '<w:t xml:space="preserve">' + xesc(seg) + "</w:t>").join("<w:br/>");
      return "<w:r>" + rPr + text + "</w:r>";
    }).join("");
  }

  function wp(pPr, content) {
    return "<w:p>" + (pPr ? "<w:pPr>" + pPr + "</w:pPr>" : "") + content + "</w:p>";
  }

  const HEADING_SZ = { 1: 40, 2: 32, 3: 27, 4: 24, 5: 24, 6: 24 }; // half-points

  function docxDocumentXml(blocks) {
    const parts = [];
    for (const b of blocks) {
      const quotePPr = b.quote
        ? '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CCCCCC"/></w:pBdr><w:ind w:left="360"/>'
        : "";
      if (b.type === "heading") {
        parts.push(wp(
          '<w:spacing w:before="240" w:after="120"/>' + quotePPr,
          docxRuns(b.runs, { forceBold: true, size: HEADING_SZ[b.level] || 24 })
        ));
      } else if (b.type === "para") {
        const allBold = b.runs.length && b.runs.every((r) => r.bold || !r.text.trim());
        if (b.math) {
          let oml = null;
          if (b.tex) {
            try {
              const ast = parseTex(b.tex);
              if (ast.items.length) oml = astToOmml(ast);
            } catch (e) {
              oml = null;
            }
          }
          if (oml) {
            parts.push(wp(
              '<w:spacing w:before="120" w:after="120"/><w:jc w:val="center"/>',
              '<m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr><m:oMath>' + oml + "</m:oMath></m:oMathPara>"
            ));
          } else {
            parts.push(wp('<w:spacing w:before="120" w:after="120"/><w:jc w:val="center"/>', docxRuns(b.runs, {})));
          }
        } else if (allBold) {
          parts.push(wp('<w:spacing w:before="200" w:after="80"/>' + quotePPr, docxRuns(b.runs, { forceBold: true, size: 26 })));
        } else {
          parts.push(wp('<w:spacing w:after="120"/>' + quotePPr, docxRuns(b.runs, b.quote ? { color: "555555" } : {})));
        }
      } else if (b.type === "code") {
        const lines = b.text.replace(/\t/g, "    ").split("\n");
        lines.forEach((line) => {
          parts.push(wp(
            '<w:shd w:val="clear" w:fill="F4F4F5"/><w:spacing w:after="0" w:line="276" w:lineRule="auto"/>' + quotePPr,
            '<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Nirmala UI"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">' + xesc(line === "" ? " " : line) + "</w:t></w:r>"
          ));
        });
        parts.push(wp('<w:spacing w:after="120"/>', ""));
      } else if (b.type === "list") {
        for (const item of b.items) {
          const bullet = item.ordered ? item.number + ". " : "\u2022 ";
          const ind = 360 * (item.level + 1);
          parts.push(wp(
            '<w:ind w:left="' + ind + '" w:hanging="280"/><w:spacing w:after="60"/>' + quotePPr,
            '<w:r><w:t xml:space="preserve">' + xesc(bullet) + "</w:t></w:r>" + docxRuns(item.runs, {})
          ));
        }
      } else if (b.type === "table") {
        const bs = '<w:tblBorders>' +
          ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => '<w:' + s + ' w:val="single" w:sz="4" w:space="0" w:color="BBBBBB"/>').join("") +
          "</w:tblBorders>";
        let t = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>' + bs + "</w:tblPr>";
        b.rows.forEach((row, ri) => {
          const isHead = b.header && ri === 0;
          t += "<w:tr>";
          row.forEach((cell) => {
            t += "<w:tc><w:tcPr>" + (isHead ? '<w:shd w:val="clear" w:fill="F3F4F6"/>' : "") + '<w:tcMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tcMar></w:tcPr>' +
              wp('<w:spacing w:after="40" w:before="40"/>',
                "<w:r>" + (isHead ? "<w:rPr><w:b/><w:bCs/></w:rPr>" : "") + '<w:t xml:space="preserve">' + xesc(cell) + "</w:t></w:r>") +
              "</w:tc>";
          });
          t += "</w:tr>";
        });
        t += "</w:tbl>" + wp('<w:spacing w:after="120"/>', "");
        parts.push(t);
      } else if (b.type === "hr") {
        parts.push(wp('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="DDDDDD"/></w:pBdr><w:spacing w:after="160"/>', ""));
      }
    }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      "<w:body>" + parts.join("") +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>' +
      "</w:body></w:document>";
  }

  const DOCX_CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    "</Types>";

  const DOCX_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    "</Relationships>";

  const DOCX_DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    "</Relationships>";

  const DOCX_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr>' +
    /* w:cs is the COMPLEX-SCRIPT font — it must be one with Bengali glyphs
       (Nirmala UI ships with Windows; Word substitutes on other OSes),
       otherwise Bangla text shows as tofu boxes. */
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Nirmala UI"/>' +
    '<w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="1A1A1A"/>' +
    "</w:rPr></w:rPrDefault>" +
    '<w:pPrDefault><w:pPr><w:spacing w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    "</w:docDefaults></w:styles>";

  function docxPackageFiles(blocks) {
    return {
      "[Content_Types].xml": DOCX_CONTENT_TYPES,
      "_rels/.rels": DOCX_RELS,
      "word/_rels/document.xml.rels": DOCX_DOC_RELS,
      "word/styles.xml": DOCX_STYLES,
      "word/document.xml": docxDocumentXml(blocks),
    };
  }

  function buildDocxBlob(blocks) {
    const zip = new window.JSZip();
    const files = docxPackageFiles(blocks);
    for (const path in files) zip.file(path, files[path], { createFolders: false });
    return zip.generateAsync({
      type: "blob",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      compression: "DEFLATE",
    });
  }

  /* =====================================================================
   * 6. Download helpers
   * =================================================================== */
  function filenameBase() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    return "AIO-" + SITE + "-response-" + stamp;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* Merge blocks from one or more picked elements; responses are
     separated by a horizontal rule in the exported document. */
  function collectBlocks(els) {
    const all = [];
    for (const el of els) {
      const blocks = extractBlocks(el);
      if (!blocks.length) continue;
      if (all.length) all.push({ type: "hr", quote: false });
      all.push(...blocks);
    }
    return all;
  }

  function exportAsPDF(els) {
    try {
      const blocks = collectBlocks(els);
      if (!blocks.length) {
        showToast("Nothing exportable found in the selection.", true);
        return;
      }
      const doc = buildPdf(blocks);
      doc.save(filenameBase() + ".pdf");
      showToast("PDF downloaded");
    } catch (err) {
      console.error("[AI Exporter] PDF error:", err);
      showToast("PDF export failed — see console (F12).", true);
    }
  }

  function exportAsDocx(els) {
    try {
      const blocks = collectBlocks(els);
      if (!blocks.length) {
        showToast("Nothing exportable found in the selection.", true);
        return;
      }
      buildDocxBlob(blocks)
        .then((blob) => {
          downloadBlob(blob, filenameBase() + ".docx");
          showToast("Word document downloaded");
        })
        .catch((err) => {
          console.error("[AI Exporter] Word error:", err);
          showToast("Word export failed — see console (F12).", true);
        });
    } catch (err) {
      console.error("[AI Exporter] Word error:", err);
      showToast("Word export failed — see console (F12).", true);
    }
  }

  /* =====================================================================
   * 7. UI: floating button, menus, picker
   * =================================================================== */
  const fab = document.createElement("div");
  fab.id = "aie-fab";
  fab.innerHTML =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>' +
    "</svg>";
  fab.title = "Export AI response (PDF / Word) — v" + VERSION;

  const menu = document.createElement("div");
  menu.id = "aie-menu";
  menu.innerHTML =
    '<div class="aie-menu-title">Export ' + SITE + " response</div>" +
    '<button class="aie-menu-item" data-action="auto">' +
      '<svg class="aie-icon-badge" viewBox="0 0 28 28" aria-hidden="true">' +
        '<defs><linearGradient id="aie-grad-auto" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#a855f7"/>' +
        '</linearGradient></defs>' +
        '<rect x="1" y="1" width="26" height="26" rx="8" fill="url(#aie-grad-auto)"/>' +
        '<rect x="2.5" y="2.5" width="23" height="11" rx="6" fill="#fff" opacity="0.16"/>' +
        '<path d="M15.6 5.2 7.8 14.6h4.5l-1.9 8.2 7.8-9.4h-4.5l1.9-8.2z" fill="#fff"/>' +
      '</svg>Export last response</button>' +
    '<button class="aie-menu-item" data-action="pick">' +
      '<svg class="aie-icon-badge" viewBox="0 0 28 28" aria-hidden="true">' +
        '<defs><linearGradient id="aie-grad-pick" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#ec4899"/><stop offset="1" stop-color="#f97316"/>' +
        '</linearGradient></defs>' +
        '<rect x="1" y="1" width="26" height="26" rx="8" fill="url(#aie-grad-pick)"/>' +
        '<rect x="2.5" y="2.5" width="23" height="11" rx="6" fill="#fff" opacity="0.16"/>' +
        '<circle cx="14" cy="14" r="6.5" fill="none" stroke="#fff" stroke-width="2"/>' +
        '<circle cx="14" cy="14" r="2.3" fill="#fff"/>' +
        '<g stroke="#fff" stroke-width="2" stroke-linecap="round">' +
          '<line x1="14" y1="4.2" x2="14" y2="6.2"/><line x1="14" y1="21.8" x2="14" y2="23.8"/>' +
          '<line x1="4.2" y1="14" x2="6.2" y2="14"/><line x1="21.8" y1="14" x2="23.8" y2="14"/>' +
        '</g>' +
      '</svg>Click to pick a response</button>';
  menu.style.display = "none";

  const formatMenu = document.createElement("div");
  formatMenu.id = "aie-format-menu";
  formatMenu.innerHTML =
    '<div class="aie-menu-title">Export as…</div>' +
    '<button class="aie-menu-item" data-format="pdf">' +
      '<svg class="aie-icon-badge" viewBox="0 0 28 28" aria-hidden="true">' +
        '<defs><linearGradient id="aie-grad-pdf" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#fb7185"/><stop offset="1" stop-color="#e11d48"/>' +
        '</linearGradient></defs>' +
        '<rect x="1" y="1" width="26" height="26" rx="8" fill="url(#aie-grad-pdf)"/>' +
        '<rect x="2.5" y="2.5" width="23" height="11" rx="6" fill="#fff" opacity="0.16"/>' +
        '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(2 2)">' +
          '<path d="M14 4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8z"/><polyline points="14 4 14 8 18 8"/>' +
        '</g>' +
      '</svg>PDF</button>' +
    '<button class="aie-menu-item" data-format="docx">' +
      '<svg class="aie-icon-badge" viewBox="0 0 28 28" aria-hidden="true">' +
        '<defs><linearGradient id="aie-grad-docx" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#60a5fa"/><stop offset="1" stop-color="#2563eb"/>' +
        '</linearGradient></defs>' +
        '<rect x="1" y="1" width="26" height="26" rx="8" fill="url(#aie-grad-docx)"/>' +
        '<rect x="2.5" y="2.5" width="23" height="11" rx="6" fill="#fff" opacity="0.16"/>' +
        '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(2 2)">' +
          '<path d="M14 4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8z"/><polyline points="14 4 14 8 18 8"/>' +
          '<line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="15.5" x2="15" y2="15.5"/>' +
        '</g>' +
      '</svg>Word (.docx)</button>' +
    '<button class="aie-menu-item aie-cancel" data-format="cancel">Cancel</button>';
  formatMenu.style.display = "none";

  const toast = document.createElement("div");
  toast.id = "aie-toast";
  toast.style.display = "none";

  const pickerBanner = document.createElement("div");
  pickerBanner.id = "aie-picker-banner";
  pickerBanner.innerHTML =
    '<span id="aie-picker-msg">Click the responses you want to export — Esc to cancel</span>' +
    '<button id="aie-picker-export" type="button">Export (0)</button>' +
    '<button id="aie-picker-cancel" type="button" aria-label="Cancel picking" title="Cancel (Esc)">' +
      '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">' +
        '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
      "</svg></button>";
  pickerBanner.style.display = "none";

  const highlightBox = document.createElement("div");
  highlightBox.id = "aie-highlight";
  highlightBox.style.display = "none";

  function mount() {
    if (!document.body) return;
    for (const el of [fab, menu, formatMenu, toast, pickerBanner, highlightBox]) {
      if (!document.body.contains(el)) document.body.appendChild(el);
    }
  }
  mount();
  new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: false });

  const TOAST_ICON_OK =
    '<svg class="aie-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="20 6 9 17 4 12"/></svg>';
  const TOAST_ICON_ERR =
    '<svg class="aie-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

  function showToast(msg, isError) {
    toast.innerHTML = isError ? TOAST_ICON_ERR : TOAST_ICON_OK;
    toast.appendChild(document.createTextNode(msg));
    toast.className = isError ? "aie-error" : "aie-success";
    toast.style.display = "flex";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => (toast.style.display = "none"), 3500);
  }

  let pendingElements = [];

  fab.addEventListener("click", (e) => {
    e.stopPropagation();
    menu.style.display = menu.style.display === "none" ? "flex" : "none";
    formatMenu.style.display = "none";
  });

  document.addEventListener("click", (e) => {
    if (!menu.contains(e.target) && e.target !== fab) menu.style.display = "none";
    if (!formatMenu.contains(e.target)) formatMenu.style.display = "none";
  });

  /* CRITICAL FIX: stopPropagation() here. Without it, this click bubbles to
     the document-level "click outside closes menus" handler above, which
     instantly closed the format menu right after opening it — making the
     "Export last response" button appear completely dead. */
  menu.addEventListener("click", (e) => {
    e.stopPropagation();
    /* closest(): the click may land on the SVG icon inside the button,
       whose own dataset has no action. */
    const btn = e.target && e.target.closest ? e.target.closest(".aie-menu-item") : null;
    const action = btn ? btn.dataset.action : null;
    if (!action) return;
    menu.style.display = "none";
    if (action === "auto") {
      const el = findLastAssistantMessage();
      if (!el) {
        showToast("Couldn't auto-detect a response — pick it manually.", true);
        startPicker();
        return;
      }
      pendingElements = [el];
      formatMenu.style.display = "flex";
    } else if (action === "pick") {
      startPicker();
    }
  });

  formatMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = e.target && e.target.closest ? e.target.closest(".aie-menu-item") : null;
    const format = btn ? btn.dataset.format : null;
    if (!format) return;
    formatMenu.style.display = "none";
    if (format === "cancel" || !pendingElements.length) {
      pendingElements = [];
      return;
    }
    const els = pendingElements;
    pendingElements = [];
    if (format === "pdf") exportAsPDF(els);
    if (format === "docx") exportAsDocx(els);
  });

  let pickerActive = false;
  let pickedEls = [];
  const selectedBoxes = [];

  /* Sort picked elements into conversation (DOM) order so the exported
     document reads top-to-bottom regardless of click order. */
  function domOrder(els) {
    return els.slice().sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  function updatePickerBanner() {
    const msg = pickerBanner.querySelector("#aie-picker-msg");
    const btn = pickerBanner.querySelector("#aie-picker-export");
    if (msg) msg.textContent = pickedEls.length
      ? pickedEls.length + " selected — click more, click again to deselect, or press Enter"
      : "Click the responses you want to export — Esc to cancel";
    if (btn) {
      btn.textContent = "Export (" + pickedEls.length + ")";
      btn.style.display = pickedEls.length ? "inline-flex" : "none";
    }
  }

  /* Selection overlays are rebuilt on selection change and merely
     repositioned on scroll/resize — chat sites scroll an inner container,
     so absolute page coordinates go stale without this. */
  function positionBox(box, el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) { box.style.display = "none"; return; } // element left the DOM (virtualized list)
    box.style.display = "block";
    box.style.top = r.top + window.scrollY + "px";
    box.style.left = r.left + window.scrollX + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
  }

  function redrawSelectedBoxes() {
    for (const b of selectedBoxes) b.remove();
    selectedBoxes.length = 0;
    domOrder(pickedEls).forEach((el, i) => {
      const box = document.createElement("div");
      box.className = "aie-selected-box";
      box.innerHTML = "<span>" + (i + 1) + "</span>";
      box._aieEl = el;
      positionBox(box, el);
      document.body.appendChild(box);
      selectedBoxes.push(box);
    });
  }

  let pickerRaf = 0;
  function onPickerScroll() {
    if (pickerRaf) return;
    pickerRaf = requestAnimationFrame(() => {
      pickerRaf = 0;
      for (const b of selectedBoxes) positionBox(b, b._aieEl);
      highlightBox.style.display = "none"; // hover rect is stale mid-scroll
    });
  }

  function startPicker() {
    if (pickerActive) return;
    pickerActive = true;
    pickedEls = [];
    redrawSelectedBoxes();
    updatePickerBanner();
    pickerBanner.style.display = "flex";
    document.body.style.cursor = "crosshair";
    document.addEventListener("mousemove", onPickerMove, true);
    document.addEventListener("click", onPickerClick, true);
    document.addEventListener("keydown", onPickerKey, true);
    document.addEventListener("scroll", onPickerScroll, true);
    window.addEventListener("resize", onPickerScroll);
  }

  function stopPicker() {
    pickerActive = false;
    pickedEls = [];
    for (const b of selectedBoxes) b.remove();
    selectedBoxes.length = 0;
    pickerBanner.style.display = "none";
    highlightBox.style.display = "none";
    highlightBox.classList.remove("aie-remove");
    document.body.style.cursor = "";
    document.removeEventListener("mousemove", onPickerMove, true);
    document.removeEventListener("click", onPickerClick, true);
    document.removeEventListener("keydown", onPickerKey, true);
    document.removeEventListener("scroll", onPickerScroll, true);
    window.removeEventListener("resize", onPickerScroll);
  }

  function finishPicker() {
    if (!pickedEls.length) {
      showToast("Nothing selected yet — click a response first.", true);
      return;
    }
    const els = domOrder(pickedEls);
    stopPicker();
    pendingElements = els;
    formatMenu.style.display = "flex";
  }

  function onPickerMove(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlightBox || pickerBanner.contains(el) || el === fab) {
      highlightBox.style.display = "none";
      return;
    }
    // Red dashed = this click would DESELECT the response under the cursor.
    const overPicked = pickedEls.some((p) => p === el || p.contains(el));
    highlightBox.classList.toggle("aie-remove", overPicked);
    positionBox(highlightBox, el);
  }

  function onPickerClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (pickerBanner.contains(e.target)) {
      if (e.target.closest("#aie-picker-export")) finishPicker();
      else if (e.target.closest("#aie-picker-cancel")) stopPicker();
      return;
    }
    if (e.target === fab || menu.contains(e.target) || formatMenu.contains(e.target)) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlightBox) return;
    // Toggle: clicking a selected response (or anything inside it) deselects it.
    const idx = pickedEls.findIndex((p) => p === el || p.contains(el));
    if (idx !== -1) pickedEls.splice(idx, 1);
    else pickedEls.push(el);
    redrawSelectedBoxes();
    updatePickerBanner();
    onPickerMove(e); // refresh hover state immediately (add ↔ remove)
  }

  function onPickerKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      stopPicker();
    } else if (e.key === "Enter") {
      e.preventDefault();
      finishPicker();
    }
  }

  /* Debug handle — lets you inspect extraction in DevTools:
     __aieDebug.extractBlocks(document.querySelector('...')) */
  window.__aieDebug = { VERSION, extractBlocks, texToPlainText, parseTex, buildPdf, docxDocumentXml, docxPackageFiles, buildDocxBlob, findLastAssistantMessage, pdfSafe };
})();
