export type PolicyChunk = { heading: string; content: string };

const MAX_CHARS = 280;

export function chunkMarkdown(markdown: string): PolicyChunk[] {
  const sections = markdown.split(/^## /m);
  const title = sections[0].split("\n")[0].replace(/^#\s*/, "").trim() || "Policy";
  const chunks: PolicyChunk[] = [];

  for (const section of sections.slice(1)) {
    const [headingLine, ...rest] = section.split("\n");
    const heading = headingLine.trim();
    const body = rest.join("\n").trim();
    if (!body) continue;
    for (const paragraph of body.split(/\n\n+/)) {
      for (const piece of packSentences(paragraph.trim())) {
        chunks.push({ heading: `${title}: ${heading}`, content: piece });
      }
    }
  }

  return chunks.length > 0 ? chunks : [{ heading: title, content: markdown.trim() }];
}

function packSentences(paragraph: string): string[] {
  const sentences = paragraph.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim().length > 0);
  if (sentences.length === 0) return [];
  const pieces: string[] = [];
  let buffer = "";
  for (const sentence of sentences) {
    const next = buffer ? `${buffer} ${sentence}` : sentence;
    if (next.length > MAX_CHARS && buffer) {
      pieces.push(buffer);
      buffer = sentence;
    } else {
      buffer = next;
    }
  }
  if (buffer) pieces.push(buffer);
  return pieces;
}
