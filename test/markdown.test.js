// Replies go out as HTML made from the agent's Markdown, and as plain text without the marks; HTML in the text is
// escaped. The reply of the local 0.3.0 test, which arrived with its asterisks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { markdownToHtml, markdownToText } = require('../dist/markdown');

const reply = `Ciao,

ti butto lì tre nomi:

1. **Riserva** — nome pulito, un po' "speakeasy" (#riserva).

2. **Ultimo Giro** — spiritoso e *italiano*.
3. **Il Quinto** — corto: vedi [il sito](https://example.com/a?b=1&c=2).

## Note
- usa \`riserva.it\`
- <script>alert(1)</script>

> citazione

A presto,
Anubi`;

test('the HTML has the marks as tags, the lists as lists, HTML in the text escaped', () => {
  const html = markdownToHtml(reply);
  assert.match(html, /<p>Ciao,<\/p>/);
  assert.match(html, /<ol>\n<li><strong>Riserva<\/strong> — nome pulito, un po' &quot;speakeasy&quot; \(#riserva\)\.<\/li>/);
  assert.match(html, /<li><strong>Ultimo Giro<\/strong> — spiritoso e <em>italiano<\/em>\.<\/li>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2">il sito<\/a>/);
  assert.match(html, /<h3>Note<\/h3>\n<ul>\n<li>usa <code>riserva\.it<\/code><\/li>\n<li>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/li>/);
  assert.match(html, /<blockquote>citazione<\/blockquote>/);
  assert.match(html, /<p>A presto,<br>\nAnubi<\/p>/);
  assert.doesNotMatch(html, /\*\*/);
  assert.doesNotMatch(html, /<script>/);
});

test('the text has no marks; links become "text (url)"', () => {
  const text = markdownToText(reply);
  assert.match(text, /^1\. Riserva — nome pulito/m);
  assert.match(text, /spiritoso e italiano\./);
  assert.match(text, /vedi il sito \(https:\/\/example\.com\/a\?b=1&c=2\)/);
  assert.match(text, /^Note$/m);
  assert.doesNotMatch(text, /\*\*|`|##/);
  assert.match(text, /A presto,\nAnubi\n$/);
});

test('a link that is not http, mailto or tel stays as text', () => {
  assert.doesNotMatch(markdownToHtml('[x](javascript:alert(1))'), /<a /);
});
