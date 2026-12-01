// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import emboss from './emboss.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function createMockHljs() {
  return {
    HASH_COMMENT_MODE: {className: 'comment', begin: '#', end: '$'},
    COMMENT(begin, end, options = {}) {
      return {
        className: 'comment',
        begin,
        end,
        ...options,
      };
    },
  };
}

function collectRegexPatterns(node, out = []) {
  if (!node || typeof node !== 'object') {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRegexPatterns(item, out);
    }
    return out;
  }
  for (const key of ['begin', 'end', 'illegal']) {
    const val = node[key];
    if (val instanceof RegExp) {
      out.push(val);
    } else if (typeof val === 'string') {
      out.push(new RegExp(val));
    }
  }
  for (const childKey of ['contains', 'variants']) {
    if (node[childKey]) {
      collectRegexPatterns(node[childKey], out);
    }
  }
  return out;
}

function unescapeHTML(value) {
  return value
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function extractSpans(html, expectedSource) {
  const tokens = [];
  const stack = [];
  const plainParts = [];
  const tagRe = /<span class="([^"]*?)">|<\/span>/g;
  let lastIdx = 0;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m.index > lastIdx) {
      const text = unescapeHTML(html.slice(lastIdx, m.index));
      plainParts.push(text);
      if (stack.length > 0 && text.length > 0) {
        tokens.push({className: stack.join(' > '), text});
      }
    }
    if (m[1] !== undefined) {
      stack.push(m[1]);
    } else {
      assert.ok(stack.length > 0, `Unmatched </span> in highlighted HTML: ${html}`);
      stack.pop();
    }
    lastIdx = tagRe.lastIndex;
  }
  if (lastIdx < html.length) {
    const text = unescapeHTML(html.slice(lastIdx));
    plainParts.push(text);
    if (stack.length > 0 && text.length > 0) {
      tokens.push({className: stack.join(' > '), text});
    }
  }
  assert.equal(stack.length, 0, `Unclosed <span> in highlighted HTML: ${html}`);
  if (expectedSource !== undefined) {
    assert.equal(
      plainParts.join(''),
      expectedSource,
      'Highlighted HTML did not preserve original source text'
    );
  }
  return tokens;
}

function findEmbFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findEmbFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.emb')) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function isRequireHljs() {
  const raw = process.env.REQUIRE_HLJS;
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

async function tryLoadRuntimeHljs() {
  const hljsPath = process.env.HLJS_PATH;
  if (hljsPath) {
    const resolved = path.resolve(process.cwd(), hljsPath);
    const code = fs.readFileSync(resolved, 'utf8');
    const sandbox = {console};
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, {filename: resolved});
    assert.ok(sandbox.hljs, `Expected global hljs after loading ${resolved}`);
    return {hljs: sandbox.hljs, source: resolved, error: null};
  }
  try {
    const mod = await import('highlight.js');
    const hljs = mod.default ?? mod;
    return {hljs, source: 'highlight.js', error: null};
  } catch (error) {
    return {hljs: null, source: null, error};
  }
}

function highlightCode(hljs, language, code, ignoreIllegals = false) {
  if (typeof hljs.versionString === 'string' && hljs.versionString.startsWith('10.')) {
    return hljs.highlight(language, code, ignoreIllegals);
  }
  return hljs.highlight(code, {language, ignoreIllegals});
}

test('emboss language definition structure and regex compilation', () => {
  const mockHljs = createMockHljs();
  const grammar = emboss(mockHljs);

  assert.equal(grammar.name, 'Emboss');
  assert.ok(Array.isArray(grammar.aliases));
  assert.ok(grammar.aliases.includes('emb'));
  assert.ok(grammar.illegal instanceof RegExp);

  assert.equal(
    grammar.keywords.keyword,
    'struct bits enum external import as if let'
  );
  assert.equal(grammar.keywords.literal, 'true false');
  assert.equal(grammar.keywords.built_in, 'this');

  assert.ok(Array.isArray(grammar.contains));
  assert.ok(grammar.contains.includes(mockHljs.HASH_COMMENT_MODE));

  const stringMode = grammar.contains.find((mode) => mode.className === 'string');
  assert.ok(stringMode, 'Expected explicit string mode in grammar.contains');
  assert.equal(stringMode.begin, '"');
  assert.equal(stringMode.end, '"');
  assert.equal(stringMode.illegal, '\n');

  const regexes = collectRegexPatterns(grammar);
  assert.ok(regexes.length >= 15, 'Expected regex patterns in grammar modes');
  for (const re of regexes) {
    assert.ok(re instanceof RegExp);
  }
});

const requireHljs = isRequireHljs();
const runtime = await tryLoadRuntimeHljs();
const skipRuntime =
  !runtime.hljs && !requireHljs
    ? 'Set HLJS_PATH or install highlight.js'
    : false;

let configuredHljs = null;

function getRuntimeHljs() {
  if (!runtime.hljs) {
    const detail = runtime.error ? `: ${runtime.error.message}` : '';
    assert.fail(
      `REQUIRE_HLJS is set but highlight.js could not be loaded${detail}`
    );
  }
  if (!configuredHljs) {
    const {hljs} = runtime;
    if (typeof hljs.debugMode === 'function') {
      hljs.debugMode();
    }
    hljs.registerLanguage('emboss', emboss);
    hljs.configure({classPrefix: ''});
    configuredHljs = hljs;
  }
  return configuredHljs;
}

test('runtime highlighting edge cases', {skip: skipRuntime}, () => {
  const hljs = getRuntimeHljs();

  assert.ok(hljs.getLanguage('emboss'), "Expected 'emboss' language to be registered");
  assert.ok(hljs.getLanguage('emb'), "Expected 'emb' alias to be registered");

  const aliasSource = 'struct Foo:';
  const aliasRes = highlightCode(hljs, 'emb', aliasSource);
  assert.deepEqual(extractSpans(aliasRes.value, aliasSource), [
    {className: 'keyword', text: 'struct'},
    {className: 'title', text: 'Foo'},
  ]);

  const cases = [
    {
      name: '$default attribute header',
      code: '[$default byte_order: "BigEndian"]',
      expected: [
        {className: 'built_in', text: '$default'},
        {className: 'attr', text: 'byte_order'},
        {className: 'string', text: '"BigEndian"'},
      ],
    },
    {
      name: 'backend attribute header',
      code: '[(cpp) namespace: "pw::bluetooth::emboss::snoop_log"]',
      expected: [
        {className: 'meta', text: '(cpp)'},
        {className: 'attr', text: 'namespace'},
        {className: 'string', text: '"pw::bluetooth::emboss::snoop_log"'},
      ],
    },
    {
      name: 'spaced backend attribute header',
      code: '[( cpp ) namespace: "foo"]\n[(\tcpp\t) $default byte_order: "LittleEndian"]',
      expected: [
        {className: 'meta', text: '( cpp )'},
        {className: 'attr', text: 'namespace'},
        {className: 'string', text: '"foo"'},
        {className: 'meta', text: '(\tcpp\t)'},
        {className: 'built_in', text: '$default'},
        {className: 'attr', text: 'byte_order'},
        {className: 'string', text: '"LittleEndian"'},
      ],
    },
    {
      name: 'combined backend and $default attribute without space',
      code: '[(cpp)$default namespace: "what"]# Comment',
      expected: [
        {className: 'meta', text: '(cpp)'},
        {className: 'built_in', text: '$default'},
        {className: 'attr', text: 'namespace'},
        {className: 'string', text: '"what"'},
        {className: 'comment', text: '# Comment'},
      ],
    },
    {
      name: 'inline field-line attribute',
      code: '  0 [+1]  UInt  zero_through_nine  [requires: 0 <= this <= 9]',
      expected: [
        {className: 'number', text: '0'},
        {className: 'number', text: '1'},
        {className: 'type', text: 'UInt'},
        {className: 'attr', text: 'requires'},
        {className: 'number', text: '0'},
        {className: 'built_in', text: 'this'},
        {className: 'number', text: '9'},
      ],
    },
    {
      name: 'negative: ternary in [+size] not attr',
      code: '  0 [+cond ? foo : bar]  UInt  x',
      expected: [
        {className: 'number', text: '0'},
        {className: 'type', text: 'UInt'},
      ],
    },
    {
      name: 'negative: ternary in [size] not attr',
      code: '  0 [cond ? foo : bar]  UInt  x',
      expected: [
        {className: 'number', text: '0'},
        {className: 'type', text: 'UInt'},
      ],
    },
    {
      name: 'negative: parenthesized expr in [size] not meta',
      code: '  0 [(foo) + 1]  UInt  x',
      expected: [
        {className: 'number', text: '0'},
        {className: 'number', text: '1'},
        {className: 'type', text: 'UInt'},
      ],
    },
    {
      name: 'enum declaration',
      code: 'enum DataLinkType:',
      expected: [
        {className: 'keyword', text: 'enum'},
        {className: 'title', text: 'DataLinkType'},
      ],
    },
    {
      name: 'bits and external declarations',
      code: 'bits Flags:\nexternal UInt:',
      expected: [
        {className: 'keyword', text: 'bits'},
        {className: 'title', text: 'Flags'},
        {className: 'keyword', text: 'external'},
        {className: 'title', text: 'UInt'},
      ],
    },
    {
      name: 'incomplete declaration with trailing comments',
      code: 'struct Foo # SomeComment\nstruct Bar -- doc\nstruct Baz --- Qux',
      expected: [
        {className: 'keyword', text: 'struct'},
        {className: 'title', text: 'Foo'},
        {className: 'comment', text: '# SomeComment'},
        {className: 'keyword', text: 'struct'},
        {className: 'title', text: 'Bar'},
        {className: 'comment', text: '-- doc'},
        {className: 'keyword', text: 'struct'},
        {className: 'title', text: 'Baz'},
        {className: 'type', text: 'Qux'},
      ],
    },
    {
      name: 'parameterized struct declaration',
      code: 'struct MultiVersion(product: Product):',
      expected: [
        {className: 'keyword', text: 'struct'},
        {className: 'title', text: 'MultiVersion'},
        {className: 'type', text: 'Product'},
      ],
    },
    {
      name: 'anonymous inline bits field',
      code: '  0 [+1]  bits:',
      expected: [
        {className: 'number', text: '0'},
        {className: 'number', text: '1'},
        {className: 'keyword', text: 'bits'},
      ],
    },
    {
      name: 'inline struct field',
      code: '  0 [+4]  struct header:',
      expected: [
        {className: 'number', text: '0'},
        {className: 'number', text: '4'},
        {className: 'keyword', text: 'struct'},
      ],
    },
    {
      name: 'ternary inside [requires: ...]',
      code: '  [requires: cond ? foo : bar]',
      expected: [
        {className: 'attr', text: 'requires'},
      ],
    },
    {
      name: 'array and bit-width field syntax UInt:8[4]',
      code: '  0 [+4]  UInt:8[4]  bytes',
      expected: [
        {className: 'number', text: '0'},
        {className: 'number', text: '4'},
        {className: 'type', text: 'UInt'},
        {className: 'number', text: '8'},
        {className: 'number', text: '4'},
      ],
    },
    {
      name: 'qualified enum reference Enum.VAL',
      code: '  [requires: this == Enum.VAL]',
      expected: [
        {className: 'attr', text: 'requires'},
        {className: 'built_in', text: 'this'},
        {className: 'type', text: 'Enum'},
        {className: 'literal', text: 'VAL'},
      ],
    },
    {
      name: 'all 14 $-builtins and unknown $foo fallback',
      code:
        '[$default byte_order: "LittleEndian"]\n' +
        '  let a = $max(1, $next)\n' +
        '  let b = $present(x) && $is_statically_sized\n' +
        '  let c = $lower_bound + $upper_bound + $static_size_in_bits\n' +
        '  let d = EntryHeader.$size_in_bits + $size_in_bytes\n' +
        '  let e = $max_size_in_bits + $max_size_in_bytes\n' +
        '  let f = $min_size_in_bits + $min_size_in_bytes + $foo',
      expected: [
        {className: 'built_in', text: '$default'},
        {className: 'attr', text: 'byte_order'},
        {className: 'string', text: '"LittleEndian"'},
        {className: 'keyword', text: 'let'},
        {className: 'built_in', text: '$max'},
        {className: 'number', text: '1'},
        {className: 'built_in', text: '$next'},
        {className: 'keyword', text: 'let'},
        {className: 'built_in', text: '$present'},
        {className: 'built_in', text: '$is_statically_sized'},
        {className: 'keyword', text: 'let'},
        {className: 'built_in', text: '$lower_bound'},
        {className: 'built_in', text: '$upper_bound'},
        {className: 'built_in', text: '$static_size_in_bits'},
        {className: 'keyword', text: 'let'},
        {className: 'type', text: 'EntryHeader'},
        {className: 'built_in', text: '$size_in_bits'},
        {className: 'built_in', text: '$size_in_bytes'},
        {className: 'keyword', text: 'let'},
        {className: 'built_in', text: '$max_size_in_bits'},
        {className: 'built_in', text: '$max_size_in_bytes'},
        {className: 'keyword', text: 'let'},
        {className: 'built_in', text: '$min_size_in_bits'},
        {className: 'built_in', text: '$min_size_in_bytes'},
        {className: 'built_in', text: '$foo'},
      ],
    },
    {
      name: 'hex, binary, and decimal numbers with valid underscores',
      code:
        '  MAX64BIT = 0x1_0000_0000_0000_0000-1\n' +
        '  0b0000_0111 0b_0000_1111 0b_00001111_11110000\n' +
        '  0x12345678_9abcdef0 10_000_000_000',
      expected: [
        {className: 'literal', text: 'MAX64BIT'},
        {className: 'number', text: '0x1_0000_0000_0000_0000'},
        {className: 'number', text: '1'},
        {className: 'number', text: '0b0000_0111'},
        {className: 'number', text: '0b_0000_1111'},
        {className: 'number', text: '0b_00001111_11110000'},
        {className: 'number', text: '0x12345678_9abcdef0'},
        {className: 'number', text: '10_000_000_000'},
      ],
    },
    {
      name: 'invalid number groupings and uppercase prefixes do not highlight',
      code: '  0X10 0B10 1000_000 0x1234_567 0b10_1 0x_123456789 1_00_0',
      expected: [],
    },
    {
      name: 'string escapes and comment markers inside strings',
      code:
        '  "a\\"b\\\\c\\nd"\n' +
        '  "# not a comment -- also not"\n' +
        '  "trailing backslash \\\\" # real comment',
      expected: [
        {className: 'string', text: '"a\\"b\\\\c\\nd"'},
        {className: 'string', text: '"# not a comment -- also not"'},
        {className: 'string', text: '"trailing backslash \\\\"'},
        {className: 'comment', text: '# real comment'},
      ],
    },
    {
      name: 'doc comment, bare --, doctag, and hash comment',
      code: '  -- doc comment\n  --\n  -- TODO: fix\n  # hash comment',
      expected: [
        {className: 'comment', text: '-- doc comment'},
        {className: 'comment', text: '--'},
        {className: 'comment', text: '-- '},
        {className: 'comment > doctag', text: 'TODO:'},
        {className: 'comment', text: ' fix'},
        {className: 'comment', text: '# hash comment'},
      ],
    },
    {
      name: 'non-doc dash sequences are not matched as doc comments',
      code: '  --bad\n  ---\n  --- heading\n  --\tfoo\n  let x = --y',
      expected: [
        {className: 'keyword', text: 'let'},
      ],
    },
    {
      name: 'enum SHOUTY value',
      code: '  UNENCAPSULATED_HCI_H1 = 1001',
      expected: [
        {className: 'literal', text: 'UNENCAPSULATED_HCI_H1'},
        {className: 'number', text: '1001'},
      ],
    },
    {
      name: 'import, boolean literals, and CamelCase type',
      code: 'import "dir/other.emb" as imp\n  if flag == true || other == false:\n    0 [+4] imp.OtherStruct val',
      expected: [
        {className: 'keyword', text: 'import'},
        {className: 'string', text: '"dir/other.emb"'},
        {className: 'keyword', text: 'as'},
        {className: 'keyword', text: 'if'},
        {className: 'literal', text: 'true'},
        {className: 'literal', text: 'false'},
        {className: 'number', text: '0'},
        {className: 'number', text: '4'},
        {className: 'type', text: 'OtherStruct'},
      ],
    },
  ];

  for (const tc of cases) {
    const res = highlightCode(hljs, 'emboss', tc.code);
    assert.equal(res.errorRaised, undefined, `Unexpected errorRaised in ${tc.name}`);
    assert.equal(res.illegal, false, `Unexpected illegal match in ${tc.name}`);
    assert.deepEqual(
      extractSpans(res.value, tc.code),
      tc.expected,
      `Mismatch in ${tc.name}`
    );
  }
});

test('runtime highlighting rejects illegal non-Emboss constructs', {skip: skipRuntime}, () => {
  const hljs = getRuntimeHljs();

  const illegalSnippets = [
    ['semicolon statement', 'int x = 1;'],
    ['braces block', 'foo { bar }'],
    ['C struct with braces and semicolons', 'struct Foo { int x; };'],
    ['C enum with braces and semicolons', 'enum Color { RED = 1 };'],
    ['C forward declaration', 'struct Foo;'],
    ['multiline escaped string continuation', '"hello\\\nworld"'],
    ['decrement before semicolon not swallowed as doc comment', 'let x = --y;'],
  ];

  for (const [name, code] of illegalSnippets) {
    const res = highlightCode(hljs, 'emboss', code);
    assert.equal(res.errorRaised, undefined, `Unexpected errorRaised in ${name}`);
    assert.equal(res.illegal, true, `Expected illegal===true for ${name}: ${code}`);
  }
});

test('runtime highlighting on all repository .emb files', {skip: skipRuntime}, () => {
  const hljs = getRuntimeHljs();

  const embFiles = [
    ...findEmbFiles(path.join(REPO_ROOT, 'testdata')),
    path.join(REPO_ROOT, 'compiler/front_end/prelude.emb'),
  ];
  assert.ok(
    embFiles.length >= 70,
    `Expected at least 70 .emb files, found ${embFiles.length}`
  );

  for (const fullPath of embFiles) {
    const relPath = path.relative(REPO_ROOT, fullPath);
    const src = fs.readFileSync(fullPath, 'utf8');
    const res = highlightCode(hljs, 'emboss', src);
    assert.equal(res.errorRaised, undefined, `Unexpected errorRaised for ${relPath}`);
    assert.equal(res.illegal, false, `Expected illegal===false for ${relPath}`);
    const spans = extractSpans(res.value, src);
    if (src.trim().length > 0) {
      assert.ok(spans.length > 0, `Expected non-empty spans for ${relPath}`);
    }
  }
});

test('runtime highlighting linear-time ReDoS regression', {skip: skipRuntime}, () => {
  const hljs = getRuntimeHljs();

  // Warm up JIT before timing pathological inputs.
  highlightCode(hljs, 'emboss', 'struct Warmup:\n  0 [+1] UInt field\n');

  const pathologicalInputs = [
    ['CAMEL_WORD', 'A' + 'a'.repeat(50000) + '_'],
    ['SHOUTY_WORD', 'A'.repeat(50000) + '_a'],
    ['ATTRIBUTE_HEADER', '[' + ' '.repeat(50000) + 'a'],
    ['NUMBER', '0x' + '1_'.repeat(25000) + 'g'],
    ['DASH_RUN', '--- '.repeat(20000)],
    ['TYPE_DECLARATION', 'struct ' + '-'.repeat(50000) + 'a'],
  ];

  for (const [label, input] of pathologicalInputs) {
    const start = performance.now();
    const res = highlightCode(hljs, 'emboss', input);
    const elapsedMs = performance.now() - start;
    assert.equal(res.errorRaised, undefined, `Unexpected errorRaised for ${label}`);
    assert.equal(res.illegal, false, `Unexpected illegal match for ${label}`);
    assert.ok(
      elapsedMs < 2000,
      `Expected ${label} to finish in < 2000ms, took ${elapsedMs.toFixed(1)}ms`
    );
  }
});

test('runtime highlightAuto does not hijack other languages', {skip: skipRuntime}, (t) => {
  const hljs = getRuntimeHljs();

  if (hljs.listLanguages().length <= 1) {
    t.skip('highlight.js bundle only registers emboss');
    return;
  }

  const otherLanguages = [
    ['PHP', '$foo = "hello"; $bar = $foo;'],
    ['Bash (semicolons)', '#!/bin/bash\nfor x in $a $b; do echo $x; done'],
    ['Bash (no semicolons)', '#!/bin/bash\nfor x in $a $b\ndo\n  echo "$x"\ndone\n'],
    ['Rust', 'struct Foo { x: u32 }\nenum Bar { A }\nlet v = true;'],
    ['JS', 'let $el = $foo; function f() { return $el; }'],
    ['Python', 'def greet(name):\n  if name:\n    return "hi " + name\n'],
    ['YAML', '---\nname: example\nversion: 1\nitems:\n  - alpha\n  - beta\n'],
    ['SQL', '-- Fetch active users\nSELECT id, name\nFROM users\nWHERE active = 1\nORDER BY id\n'],
    ['PowerShell', '$default = "abc"\n$max = 10\n$next = $max + 1\nWrite-Output $next\n'],
    ['Perl (no semicolons)', 'my $default = "abc"\nmy $max = 10\nmy $next = $max\n'],
    ['Makefile', 'all:\n\techo $default $next $max\n'],
  ];

  for (const [label, snippet] of otherLanguages) {
    const autoRes = hljs.highlightAuto(snippet);
    assert.notEqual(
      autoRes.language,
      'emboss',
      `highlightAuto misclassified ${label} snippet as emboss (relevance=${autoRes.relevance})`
    );
  }

  const embossSnippet =
    '[$default byte_order: "LittleEndian"]\n' +
    'struct Header:\n' +
    '  0 [+4] UInt length\n' +
    '  $next [+4] UInt flags\n';
  const embossAuto = hljs.highlightAuto(embossSnippet);
  assert.equal(embossAuto.language, 'emboss');

  const realEmbFiles = [
    'testdata/complex_structure.emb',
    'testdata/bits.emb',
    'testdata/requires.emb',
    'testdata/virtual_field.emb',
  ];
  for (const relPath of realEmbFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    const autoRes = hljs.highlightAuto(src);
    assert.equal(
      autoRes.language,
      'emboss',
      `Expected highlightAuto to detect ${relPath} as emboss, got ${autoRes.language} (relevance=${autoRes.relevance})`
    );
  }
});
