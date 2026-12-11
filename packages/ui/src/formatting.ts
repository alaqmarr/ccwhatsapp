import React from "react";
import { normalizeInlinePhoneCandidate } from "./helpers";

const h = React.createElement;

const LEAKED_JSON_KEYS = [
  "answer",
  "customerReply",
  "polished",
  "smartReplyText",
  "whatsappSummaryText",
  "reply",
  "message",
  "summary",
  "bodyText",
] as const;

const LEAKED_JSON_FENCE_LOOKS_RE = /(?:^|\s)```(?:json)?\s*\{/i;
const LEAKED_JSON_KEY_LOOKS_RE =
  /\{\s*"(?:answer|customerReply|polished|smartReplyText|whatsappSummaryText|reply|message|summary|bodyText)"\s*:/i;
const LEAKED_JSON_MENTION_RE =
  /^(@[^\n{`]{1,60}?)\s+(```(?:json)?\s*\{|\{\s*"(?:answer|customerReply|polished|smartReplyText|whatsappSummaryText|reply|message|summary|bodyText)")/i;
const LEAKED_JSON_CLOSED_FENCE_RE = /```(?:json)?\s*([\s\S]*?)\s*```/i;
const LEAKED_JSON_OPEN_FENCE_RE = /^```(?:json)?\s*/i;
const LEAKED_JSON_END_FENCE_RE = /\s*```$/i;
const LEAKED_JSON_COMMA_NEXT_RE = /^,\s*(?:[}\]]|"[a-zA-Z0-9_]+"\s*:)/;
const LEAKED_JSON_TRAILING_RE = /"?\s*\}?\s*`{0,3}\s*$/;
const LEAKED_JSON_BOLD_RE = /\*\*([^*\n]+)\*\*/g;
const LEAKED_KEY_EXTRACTORS = LEAKED_JSON_KEYS.map(
  (key) => new RegExp(`"${key}"\\s*:\\s*"`)
);

const TOKEN_PATTERN_WITH_PHONE =
  "(`[^`\\n]+`)|((?<![a-zA-Z0-9@./-])(?:https?:\\/\\/[^\\s<]+|www\\.[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+(?:\\/[^\\s<]*)?|(?:classicconcepts\\.in|classicedge53\\.com|ccapl\\.cc|track\\.ccapl\\.cc|rate\\.ccapl\\.cc|whatsapp\\.com)(?:\\/[^\\s<]*)?))|(\\*\\*[^*\\n]+\\*\\*)|((?<![a-zA-Z0-9])\\*[^\\s*\\n](?:[^*\\n]*[^\\s*\\n])?\\*(?![a-zA-Z0-9]))|((?<![a-zA-Z0-9])_[^\\s_\\n](?:[^_\\n]*[^\\s_\\n])?_(?![a-zA-Z0-9]))|((?<![a-zA-Z0-9])~[^\\s~\\n](?:[^~\\n]*[^\\s~\\n])?~(?![a-zA-Z0-9]))|((?<![a-zA-Z0-9₹$#/.+-])(?:\\+\\d{1,3}[\\s.-]?(?:\\(?\\d{2,5}\\)?[\\s.-]?){2,4}\\d{2,5}|(?:0|91[\\s.-]?)?[6-9]\\d{4}[\\s.-]?\\d{5}|(?:0|91[\\s.-]?)?[6-9]\\d{2}[\\s.-]?\\d{3}[\\s.-]?\\d{4})(?![a-zA-Z0-9]))";

const TOKEN_PATTERN_NO_PHONE =
  "(`[^`\\n]+`)|((?<![a-zA-Z0-9@./-])(?:https?:\\/\\/[^\\s<]+|www\\.[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+(?:\\/[^\\s<]*)?|(?:classicconcepts\\.in|classicedge53\\.com|ccapl\\.cc|track\\.ccapl\\.cc|rate\\.ccapl\\.cc|whatsapp\\.com)(?:\\/[^\\s<]*)?))|(\\*\\*[^*\\n]+\\*\\*)|((?<![a-zA-Z0-9])\\*[^\\s*\\n](?:[^*\\n]*[^\\s*\\n])?\\*(?![a-zA-Z0-9]))|((?<![a-zA-Z0-9])_[^\\s_\\n](?:[^_\\n]*[^\\s_\\n])?_(?![a-zA-Z0-9]))|((?<![a-zA-Z0-9])~[^\\s~\\n](?:[^~\\n]*[^\\s~\\n])?~(?![a-zA-Z0-9]))";

// Depth-indexed pool (0..2) so recursive spans never stomp each other's lastIndex
const TOKEN_REGEXES_WITH_PHONE = [
  new RegExp(TOKEN_PATTERN_WITH_PHONE, "g"),
  new RegExp(TOKEN_PATTERN_WITH_PHONE, "g"),
  new RegExp(TOKEN_PATTERN_WITH_PHONE, "g"),
];
const TOKEN_REGEXES_NO_PHONE = [
  new RegExp(TOKEN_PATTERN_NO_PHONE, "g"),
  new RegExp(TOKEN_PATTERN_NO_PHONE, "g"),
  new RegExp(TOKEN_PATTERN_NO_PHONE, "g"),
];

/**
 * Pure, client-safe sanitizer that unwraps already-stored leaked AI JSON envelopes
 * (including truncated ```json blocks preceded by @Staff mentions) so historical messages
 * always render cleanly in inbox bubbles and thread previews.
 */
export function sanitizeLeakedAiJsonText(raw: string): string {
  const input = String(raw || "");
  if (!input || (!input.includes("{") && !input.includes("```"))) {
    return input;
  }

  const trimmed = input.trim();
  const looksLikeJson =
    LEAKED_JSON_FENCE_LOOKS_RE.test(trimmed) ||
    LEAKED_JSON_KEY_LOOKS_RE.test(trimmed);
  if (!looksLikeJson) {
    return input;
  }

  let prefix = "";
  let jsonRegion = trimmed;

  const mentionMatch = trimmed.match(LEAKED_JSON_MENTION_RE);
  if (mentionMatch && mentionMatch.index === 0) {
    prefix = `${mentionMatch[1].trim()} `;
    jsonRegion = trimmed.slice(mentionMatch[1].length).trim();
  }

  const closedFence = jsonRegion.match(LEAKED_JSON_CLOSED_FENCE_RE);
  if (closedFence && closedFence[1] && closedFence[1].includes("{")) {
    jsonRegion = closedFence[1].trim();
  } else {
    jsonRegion = jsonRegion
      .replace(LEAKED_JSON_OPEN_FENCE_RE, "")
      .replace(LEAKED_JSON_END_FENCE_RE, "")
      .trim();
  }

  let extracted = "";
  const len = jsonRegion.length;
  for (const rx of LEAKED_KEY_EXTRACTORS) {
    const m = rx.exec(jsonRegion);
    if (!m || m.index === undefined) continue;

    const start = m.index + m[0].length;
    let end = len;
    let escaped = false;
    for (let i = start; i < len; i++) {
      const ch = jsonRegion[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        let k = i + 1;
        while (k < len && (jsonRegion[k] === " " || jsonRegion[k] === "\t" || jsonRegion[k] === "\n" || jsonRegion[k] === "\r")) {
          k++;
        }
        const nextCh = k < len ? jsonRegion[k] : "";
        if (
          k === len ||
          nextCh === "}" ||
          nextCh === "]" ||
          (nextCh === "," &&
            LEAKED_JSON_COMMA_NEXT_RE.test(jsonRegion.slice(k, k + 64)))
        ) {
          end = i;
          break;
        }
      }
    }

    const candidate = jsonRegion
      .slice(start, end)
      .replace(LEAKED_JSON_TRAILING_RE, "")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "")
      .replace(/\\t/g, " ")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
      .trim();
    if (candidate) {
      extracted = candidate;
      break;
    }
  }

  if (!extracted) return input;
  const normalized = extracted.replace(LEAKED_JSON_BOLD_RE, "*$1*");
  return prefix && !normalized.startsWith(prefix.trim())
    ? `${prefix}${normalized}`
    : normalized;
}

export function stripWhatsAppFormatting(text: string): string {
  if (!text) return "";
  return sanitizeLeakedAiJsonText(String(text))
    .replace(/\r\n/g, "\n")
    .replace(/\\n/g, " ")
    .replace(/```([\s\S]*?)```/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(
      /(?<![a-zA-Z0-9])\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*(?![a-zA-Z0-9])/g,
      "$1"
    )
    .replace(
      /(?<![a-zA-Z0-9])_([^\s_\n](?:[^_\n]*[^\s_\n])?)_(?![a-zA-Z0-9])/g,
      "$1"
    )
    .replace(
      /(?<![a-zA-Z0-9])~([^\s~\n](?:[^~\n]*[^\s~\n])?)~(?![a-zA-Z0-9])/g,
      "$1"
    )
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function renderWhatsAppInline(
  input: string,
  keyPrefix: string,
  depth = 0,
  onPhoneClick?: (phone: string, rawDisplay: string) => void
): React.ReactNode[] {
  if (!input) return [];
  if (depth > 2) return [input];

  const nodes: React.ReactNode[] = [];
  const tokenRegex = (
    onPhoneClick ? TOKEN_REGEXES_WITH_PHONE : TOKEN_REGEXES_NO_PHONE
  )[depth];
  tokenRegex.lastIndex = 0;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let tokenCount = 0;

  while ((match = tokenRegex.exec(input)) !== null) {
    const start = match.index;
    const raw = match[0];

    if (start > lastIdx) {
      nodes.push(input.slice(lastIdx, start));
    }

    const k = `${keyPrefix}_t${tokenCount++}`;

    if (match[1]) {
      nodes.push(
        h(
          "code",
          {
            key: k,
            className:
              "px-1 py-0.5 rounded bg-black/[0.06] font-mono text-[0.9em] text-neutral-900",
          },
          raw.slice(1, -1)
        )
      );
      lastIdx = start + raw.length;
    } else if (match[2]) {
      // URL: trim trailing punctuation or formatting wrappers cleanly
      let cleanUrl = raw;
      let trailing = "";
      while (/[.,;:!?)*_~]$/.test(cleanUrl)) {
        if (
          cleanUrl.endsWith(")") &&
          (cleanUrl.match(/\(/g) || []).length >=
            (cleanUrl.match(/\)/g) || []).length
        ) {
          break;
        }
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      const hrefUrl = /^https?:\/\//i.test(cleanUrl)
        ? cleanUrl
        : `https://${cleanUrl}`;
      nodes.push(
        h(
          "a",
          {
            key: k,
            href: hrefUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            onClick: (e: React.MouseEvent<HTMLAnchorElement>) =>
              e.stopPropagation(),
            className:
              "text-[#027eb5] hover:underline break-all font-medium [overflow-wrap:anywhere]",
          },
          cleanUrl
        )
      );
      if (trailing) nodes.push(trailing);
      lastIdx = start + raw.length;
    } else if (match[3]) {
      const inner = raw.slice(2, -2);
      nodes.push(
        h(
          "strong",
          { key: k, className: "font-semibold text-neutral-950" },
          ...renderWhatsAppInline(inner, k, depth + 1, onPhoneClick)
        )
      );
      lastIdx = start + raw.length;
    } else if (match[4]) {
      const inner = raw.slice(1, -1);
      nodes.push(
        h(
          "strong",
          { key: k, className: "font-semibold text-neutral-950" },
          ...renderWhatsAppInline(inner, k, depth + 1, onPhoneClick)
        )
      );
      lastIdx = start + raw.length;
    } else if (match[5]) {
      const inner = raw.slice(1, -1);
      nodes.push(
        h(
          "em",
          { key: k, className: "italic" },
          ...renderWhatsAppInline(inner, k, depth + 1, onPhoneClick)
        )
      );
      lastIdx = start + raw.length;
    } else if (match[6]) {
      const inner = raw.slice(1, -1);
      nodes.push(
        h(
          "del",
          { key: k, className: "line-through opacity-80" },
          ...renderWhatsAppInline(inner, k, depth + 1, onPhoneClick)
        )
      );
      lastIdx = start + raw.length;
    } else if (match[7]) {
      const normalizedPhone = onPhoneClick
        ? normalizeInlinePhoneCandidate(raw)
        : null;
      if (normalizedPhone && onPhoneClick) {
        nodes.push(
          h(
            "button",
            {
              key: k,
              type: "button",
              onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                onPhoneClick(normalizedPhone, raw.trim());
              },
              title: `Open or start WhatsApp chat with ${normalizedPhone}`,
              className:
                "inline text-[#008069] hover:text-[#006452] underline decoration-[#00a884]/60 underline-offset-2 font-medium cursor-pointer",
            },
            raw
          )
        );
      } else {
        nodes.push(raw);
      }
      lastIdx = start + raw.length;
    } else {
      nodes.push(raw);
      lastIdx = start + raw.length;
    }
  }

  if (lastIdx < input.length) {
    nodes.push(input.slice(lastIdx));
  }

  return nodes;
}

export const WhatsAppFormattedText = React.memo(function WhatsAppFormattedText({
  text,
  className = "",
  onPhoneClick,
}: {
  text: string;
  className?: string;
  onPhoneClick?: (phone: string, rawDisplay: string) => void;
}) {
  const renderedSegments = React.useMemo(() => {
    if (!text) return null;

    const normalized = String(text)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\\n/g, "\n");

    // Split by fenced ```code blocks``` first
    const segments = normalized.split(/(```[\s\S]*?```)/g);

    return segments.map((seg, segIdx) => {
      if (seg.startsWith("```") && seg.endsWith("```") && seg.length >= 6) {
        const codeBody = seg.slice(3, -3).replace(/^\n+|\n+$/g, "");
        return h(
          "pre",
          {
            key: `cb_${segIdx}`,
            className:
              "my-1.5 p-2 rounded-md bg-black/[0.06] font-mono text-[12px] leading-relaxed max-w-full overflow-x-auto whitespace-pre-wrap break-all",
          },
          codeBody
        );
      }

      const lines = seg.split("\n");
      return h(
        React.Fragment,
        { key: `seg_${segIdx}` },
        lines.map((line, lineIdx) => {
          const isLastLine = lineIdx === lines.length - 1;
          const trimmed = line.trimStart();

          // Empty line produces clean paragraph spacing
          if (line.trim() === "") {
            return !isLastLine
              ? h("div", { key: `br_${segIdx}_${lineIdx}`, className: "h-2" })
              : null;
          }

          // Blockquote (> text)
          if (/^>\s+/.test(trimmed)) {
            const quoteText = trimmed.replace(/^>\s+/, "");
            return h(
              "div",
              {
                key: `q_${segIdx}_${lineIdx}`,
                className:
                  "my-0.5 pl-2.5 border-l-2 border-emerald-600/50 text-neutral-700 min-w-0 [overflow-wrap:anywhere]",
              },
              ...renderWhatsAppInline(
                quoteText,
                `q_${segIdx}_${lineIdx}`,
                0,
                onPhoneClick
              )
            );
          }

          // Bullet list
          const bulletMatch = trimmed.match(/^(?:[•●▪-]\s+|\*\s+)(.+)$/);
          if (bulletMatch) {
            return h(
              "div",
              {
                key: `ul_${segIdx}_${lineIdx}`,
                className: "flex items-start gap-1.5 my-0.5 min-w-0",
              },
              h(
                "span",
                {
                  className:
                    "select-none text-current opacity-75 shrink-0 leading-[1.48]",
                },
                "•"
              ),
              h(
                "span",
                { className: "min-w-0 flex-1 [overflow-wrap:anywhere]" },
                ...renderWhatsAppInline(
                  bulletMatch[1],
                  `ul_${segIdx}_${lineIdx}`,
                  0,
                  onPhoneClick
                )
              )
            );
          }

          // Numbered list (1. text)
          const numMatch = trimmed.match(/^(\d{1,2}[.)])\s+(.+)$/);
          if (numMatch) {
            return h(
              "div",
              {
                key: `ol_${segIdx}_${lineIdx}`,
                className: "flex items-start gap-1.5 my-0.5 min-w-0",
              },
              h(
                "span",
                { className: "font-semibold shrink-0 leading-[1.48]" },
                numMatch[1]
              ),
              h(
                "span",
                { className: "min-w-0 flex-1 [overflow-wrap:anywhere]" },
                ...renderWhatsAppInline(
                  numMatch[2],
                  `ol_${segIdx}_${lineIdx}`,
                  0,
                  onPhoneClick
                )
              )
            );
          }

          return h(
            React.Fragment,
            { key: `ln_${segIdx}_${lineIdx}` },
            ...renderWhatsAppInline(
              line,
              `ln_${segIdx}_${lineIdx}`,
              0,
              onPhoneClick
            ),
            !isLastLine && lines[lineIdx + 1]?.trim() !== "" ? "\n" : null
          );
        })
      );
    });
  }, [text, onPhoneClick]);

  if (!renderedSegments) return null;

  return h(
    "div",
    {
      className: `min-w-0 max-w-full whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-[1.48] ${className}`,
    },
    renderedSegments
  );
});
