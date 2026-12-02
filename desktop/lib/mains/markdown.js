'use strict';

/**
 * markdown.js — petit convertisseur Markdown → HTML pour le PDF des rapports.
 *
 * Tout le texte est échappé AVANT toute mise en forme : un rapport ne peut jamais produire de balise, de script ni
 * de lien actif. Les liens [texte](adresse) sont rendus en texte simple suivi de l'adresse. Aucun style distant.
 * Sous-ensemble : titres #..###, paragraphes, listes à puces et numérotées, citations >, code ``` ```, ligne ---,
 * **gras**, *italique*, `code`.
 */

const escapeHtml = (text) => String(text)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function inline(raw) {
  let s = escapeHtml(raw);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s;
}

function markdownToHtmlBody(markdown) {
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let paragraph = [];
  let list = null; // { tag, items }
  let inCode = false;
  let code = [];

  const flushParagraph = () => { if (paragraph.length) { out.push(`<p>${inline(paragraph.join(' '))}</p>`); paragraph = []; } };
  const flushList = () => {
    if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; }
  };

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) { out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`); code = []; inCode = false; } else { flushParagraph(); flushList(); inCode = true; }
      continue;
    }
    if (inCode) { code.push(line); continue; }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    let m;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flushParagraph(); flushList(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { flushParagraph(); flushList(); out.push('<hr>'); continue; }
    if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      flushParagraph();
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    if ((m = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/))) {
      flushParagraph();
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
      list.items.push(m[1]);
      continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) { flushParagraph(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    flushList();
    paragraph.push(line.trim());
  }
  if (inCode) out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  flushParagraph();
  flushList();
  return out.join('\n');
}

const PAGE_CSS = 'body{font-family:Segoe UI,Arial,sans-serif;font-size:11pt;line-height:1.5;color:#111;margin:0}' +
  'h1{font-size:20pt;margin:0 0 6pt}h2{font-size:14pt;margin:16pt 0 4pt;border-bottom:1px solid #ccc;padding-bottom:2pt}h3{font-size:12pt;margin:12pt 0 3pt}' +
  'p{margin:4pt 0}ul,ol{margin:4pt 0 4pt 18pt;padding:0}li{margin:2pt 0}code{font-family:Consolas,monospace;font-size:10pt;background:#f2f2f2}' +
  'pre{background:#f2f2f2;padding:6pt;white-space:pre-wrap}blockquote{margin:4pt 0 4pt 8pt;padding-left:8pt;border-left:3px solid #bbb;color:#444}';

/** Page HTML complète : aucun script, aucune ressource distante, CSP fermée. */
function markdownToHtmlPage(markdown, title = '') {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style></head><body>${markdownToHtmlBody(markdown)}</body></html>`;
}

module.exports = { markdownToHtmlBody, markdownToHtmlPage, escapeHtml };
