/** The pages in the original's own tests. */
export const pages = [
`                <html><head><title> Getting started </title></head><body>
<h1>Start</h1><p>Install <b>JHarness</b> and read <a href="../api/index.html">the API</a>
or <a href="https://other.example/x">this</a>.</p>
<h2>Steps</h2><ol><li>Download</li><li>Run <code>jharness</code></li></ol>
<ul><li>a<ul><li>nested</li></ul></li><li>b</li></ul>
<pre><code class="language-java">int x = 1;
int y = 2;</code></pre>
<p>Line<br>break</p><hr><img src="x.png" alt="Diagram"></body></html>
`,
`                <html><head><style>p{}</style><script>alert(1)</script></head><body>
<header>Site header</header><nav><a href="/">Home</a></nav>
<main><p>Body text</p><div hidden>hidden one</div><span aria-hidden="true">hidden two</span>
<div style="display: none">hidden three</div><noscript>enable js</noscript>
<form><input value="x"><button>Go</button></form><svg><text>svg</text></svg>
<a href="javascript:evil()">click</a></main><footer>Footer</footer>
<template><p>tpl</p></template><iframe src="x"></iframe></body></html>
`,
"<p>unclosed <b>bold <i>both</p><p>next",
];
