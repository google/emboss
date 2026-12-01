# Highlight.js Support for Emboss

This directory contains an ES module language definition (`emboss.js`) for
[Highlight.js](https://highlightjs.org/) supporting Emboss (`.emb`) files. It is
compatible with Highlight.js v10 and v11.

## Usage

Register the language (also exposed under the `emb` alias) before highlighting.
The returned `result.value` contains the highlighted HTML string.

### Highlight.js v11 (Node.js / bundlers)

```js
import hljs from 'highlight.js/lib/core';
import emboss from './emboss.js';

hljs.registerLanguage('emboss', emboss);

const result = hljs.highlight(sourceCode, {language: 'emboss'});
console.log(result.value);
```

Or with the full `highlight.js` bundle:

```js
import hljs from 'highlight.js';
import emboss from './emboss.js';

hljs.registerLanguage('emboss', emboss);
```

### Browser (`<script type="module">`)

`emboss.js` is an ES module rather than a self-registering global script, so
import it from a module script:

```html
<script type="module">
  import hljs from 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11/es/core.min.js';
  import emboss from './emboss.js';

  hljs.registerLanguage('emboss', emboss);
  hljs.highlightAll();
</script>
```

### Highlight.js v10

Highlight.js v10 uses the legacy positional `highlight` signature:

```js
hljs.registerLanguage('emboss', emboss);

const result = hljs.highlight('emboss', sourceCode);
console.log(result.value);
```

## Running Tests

Requires Node.js 20+ (`node:test`). Structural and regex checks require no
external packages:

```bash
node --test integration/highlightjs/emboss_test.mjs
```

To run the full tokenization, `testdata/`, `prelude.emb`, and auto-detection
suite via npm (setting `REQUIRE_HLJS=1` so the test fails instead of skipping if
`highlight.js` cannot be loaded):

```bash
npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund highlight.js@11.12.0
REQUIRE_HLJS=1 node --test integration/highlightjs/emboss_test.mjs
```

Or against a prebuilt `highlight.pack.js` / `highlight.min.js` bundle:

```bash
REQUIRE_HLJS=1 HLJS_PATH=/path/to/highlight.min.js node --test integration/highlightjs/emboss_test.mjs
```
