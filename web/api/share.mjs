import { escapeXml, ORIGIN, parseCardParams } from './_lib/card.mjs';

export default function handler(req, res) {
  const card = parseCardParams(req.query);
  const imagePath = `/api/card.png?${card.canonicalQs}`;
  const imageUrl = escapeXml(ORIGIN + imagePath);
  const shareUrl = escapeXml(`${ORIGIN}/s?${card.canonicalQs}`);
  const title = escapeXml(card.title), description = escapeXml(card.message), alt = escapeXml(card.alt);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.statusCode = 200;
  res.end(`<!doctype html>
<html lang="en" class="${card.theme}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="canonical" href="${shareUrl}">
  <meta name="description" content="${description}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${imageUrl}">
  <meta name="twitter:image:alt" content="${alt}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="OneContext">
  <meta property="og:url" content="${shareUrl}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${imageUrl}">
  <meta property="og:image:alt" content="${alt}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="675">
  <style>
    :root { color-scheme:dark; --bg:#0a0a0b; --ink:#ececef; --line:#333337; --sage:#7ea895; --edge:#ffffff1a }
    .light { color-scheme:light; --bg:#f6f6f4; --ink:#111113; --line:#c9cace; --sage:#2f634f; --edge:#0000001a }
    * { box-sizing:border-box }
    html { height:100%; background:var(--bg); color:var(--ink); font:14px system-ui,sans-serif }
    body { margin:0; min-height:100%; display:grid; place-items:center; padding:clamp(14px,4vw,56px) }
    main { width:min(100%,1200px); min-width:0 }
    img { display:block; width:100%; height:auto; outline:1px solid var(--edge); outline-offset:-1px }
    section { margin-top:18px; display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:12px }
    code, button, a { display:flex; align-items:center; min-height:48px; border-radius:0; border:1px solid var(--line) }
    code { white-space:pre; overflow:auto; padding:0 16px; user-select:all; font:14px ui-monospace,Menlo,monospace }
    button, a { justify-content:center; padding:0 22px; cursor:pointer; background:var(--bg); color:var(--ink); font:inherit; font-weight:550; text-decoration:none }
    button:hover { border-color:var(--sage); color:var(--sage) }
    a { background:var(--ink); color:var(--bg); border-color:var(--ink) }
    a:hover { background:var(--sage); border-color:var(--sage) }
    :focus-visible { outline:2px solid var(--sage); outline-offset:3px }
    ::selection { background:var(--sage); color:var(--bg) }
    @media (max-width:880px) {
      section { grid-template-columns:1fr 2fr; gap:10px; margin-top:12px }
      code { grid-column:1/-1; padding:0 10px; font-size:clamp(10px,2.6vw,14px) }
      button, a { padding:0 8px }
    }
  </style>
</head>
<body>
  <main>
    <img src="${escapeXml(imagePath)}" alt="${alt}" width="1200" height="675">
    <section aria-label="Install OneContext">
      <code id="command">npm i -g @wecre8agency/onecontext &amp;&amp; onecontext install</code>
      <button type="button" aria-live="polite">Copy</button>
      <a href="${ORIGIN}/">Explore OneContext</a>
    </section>
  </main>
  <script>
    const button = document.querySelector('button');
    const command = document.querySelector('#command');
    let reset;
    button.addEventListener('click', async () => {
      clearTimeout(reset);
      try {
        await navigator.clipboard.writeText(command.textContent);
        button.textContent = 'Copied';
      } catch {
        const selection = window.getSelection();
        selection.selectAllChildren(command);
        button.textContent = 'Copy manually';
      }
      reset = setTimeout(() => { button.textContent = 'Copy'; }, 2500);
    });
  </script>
</body>
</html>`);
}
