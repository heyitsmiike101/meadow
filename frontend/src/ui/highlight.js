// A small syntax colouring: a few grammars that return
// ranges for ProseMirror decorations instead of building DOM nodes.

// Sticky so each rule can be tried AT a position rather than searched for.
function rule(type, source) {
  return { type: type, re: new RegExp(source, "y") };
}

var NUM = "\\b(?:0[xXbB][0-9a-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b";

function words(list) {
  return "\\b(?:" + list.join("|") + ")\\b";
}

var LANGS = {
  python: [
    rule("com", "#[^\\n]*"),
    rule("str", "[rbuf]{0,2}(?:'''[\\s\\S]*?'''|\"\"\"[\\s\\S]*?\"\"\")"),
    rule("str", "[rbuf]{0,2}(?:'(?:\\\\.|[^'\\\\\\n])*'|\"(?:\\\\.|[^\"\\\\\\n])*\")"),
    rule("kw", words([
      "def", "class", "return", "if", "elif", "else", "for", "while", "in",
      "not", "and", "or", "import", "from", "as", "with", "try", "except",
      "finally", "raise", "yield", "lambda", "pass", "break", "continue",
      "global", "nonlocal", "assert", "del", "async", "await", "is",
    ])),
    rule("lit", words(["True", "False", "None", "self", "cls"])),
    rule("num", NUM),
  ],
  c: [
    rule("com", "//[^\\n]*"),
    rule("com", "/\\*[\\s\\S]*?\\*/"),
    rule("pre", "^[ \\t]*#[ \\t]*\\w+"),
    rule("str", "(?:'(?:\\\\.|[^'\\\\\\n])*'|\"(?:\\\\.|[^\"\\\\\\n])*\")"),
    rule("kw", words([
      "auto", "break", "case", "char", "const", "continue", "default", "do",
      "double", "else", "enum", "extern", "float", "for", "goto", "if",
      "inline", "int", "long", "register", "restrict", "return", "short",
      "signed", "sizeof", "static", "struct", "switch", "typedef", "union",
      "unsigned", "void", "volatile", "while",
    ])),
    rule("lit", words(["NULL", "true", "false"])),
    rule("num", NUM),
  ],
  json: [
    // A key is a string followed by a colon; matched as one unit so it can be
    // coloured differently from a value that happens to be a string too.
    rule("key", "\"(?:\\\\.|[^\"\\\\])*\"(?=\\s*:)"),
    rule("str", "\"(?:\\\\.|[^\"\\\\])*\""),
    rule("lit", words(["true", "false", "null"])),
    rule("num", "-?" + NUM),
  ],
  // YARA: rule files are mostly sections, string identifiers and modifiers,
  // and those are what carry the meaning when you are skim-reading one.
  yara: [
    rule("com", "//[^\\n]*"),
    rule("com", "/\\*[\\s\\S]*?\\*/"),
    rule("str", "\"(?:\\\\.|[^\"\\\\\\n])*\""),
    rule("str", "\\{[0-9a-fA-F?\\s\\[\\]\\-()|]+\\}"),      // hex string
    rule("str", "/(?:\\\\.|[^/\\\\\\n])+/[a-z]*"),          // regex string
    rule("kw", words([
      "rule", "private", "global", "import", "include", "meta", "strings",
      "condition",
    ])),
    rule("lit", words([
      "and", "or", "not", "any", "all", "them", "for", "of", "at", "in",
      "filesize", "entrypoint", "true", "false", "contains", "matches",
    ])),
    rule("mod", words([
      "nocase", "wide", "ascii", "fullword", "xor", "base64",
    ])),
    rule("var", "[$#@!][a-zA-Z0-9_*]*"),                    // string identifier
    rule("num", NUM),
  ],
};

// Aliases, so a fence written the way the language is usually written still
// finds its rules. The class on the <pre> is whatever was typed after ```.
var ALIASES = {
  py: "python", python3: "python", js: null,
  "c++": "c", cpp: "c", h: "c",
  yar: "yara", yara_rule: "yara",
};

function rulesFor(name) {
  var key = String(name || "").toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ALIASES, key)) key = ALIASES[key];
  return (key && LANGS[key]) || null;
}

export function tokens(text, language) {
  const rules = rulesFor(language)
  const out = []
  if (!rules) return out
  let i = 0
  while (i < text.length) {
    let len = 0
    for (const r of rules) {
      r.re.lastIndex = i
      const found = r.re.exec(text)
      if (found && found[0].length) {
        len = found[0].length
        out.push([i, i + len, 'hl-' + r.type])
        break
      }
    }
    i += len || 1
  }
  return out
}
