const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const safeUrl = (url: string) => (/^(https?:|mailto:|\/|#)/i.test(url) ? url : "#");

const inline = (text: string) =>
  escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => `<a href="${safeUrl(url)}">${label}</a>`);

/**
 * A small Markdown renderer for the editor preview: headings, paragraphs, lists, quotes, code
 * blocks, links, bold, italic and inline code. All input is escaped before any markup is added,
 * so raw HTML in an entry never reaches the page.
 */
export const renderMarkdown = (source: string) => {
  const html: Array<string> = [];
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  let paragraph: Array<string> = [];
  let list: { tag: "ul" | "ol"; items: Array<string> } | null = null;

  const flush = () => {
    if (paragraph.length) html.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
    if (list) html.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.startsWith("```")) {
      flush();
      const code: Array<string> = [];
      while (++index < lines.length && !(lines[index] ?? "").startsWith("```")) code.push(lines[index] ?? "");
      html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = (heading[1] ?? "#").length;
      html.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
    } else if (bullet || numbered) {
      const tag = bullet ? "ul" : "ol";
      if (paragraph.length || (list && list.tag !== tag)) flush();
      list ??= { tag, items: [] };
      list.items.push((bullet ?? numbered)?.[1] ?? "");
    } else if (quote) {
      flush();
      html.push(`<blockquote>${inline(quote[1] ?? "")}</blockquote>`);
    } else if (line.trim() === "") {
      flush();
    } else {
      if (list) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return html.join("\n");
};
