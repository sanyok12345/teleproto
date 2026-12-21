import type { FormattedText, TextEntity } from "../model";
import { entityEnd } from "../rules";
import { formatDateFormat } from "../links/dateFormat";
import { fixEntities, removeEmptyEntities } from "../normalize/nesting";

export const HTML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function escapeText(text: string): string {
    return text.replace(/[&<>]/g, (char) => HTML_ESCAPES[char]);
}

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"]/g, (char) => HTML_ESCAPES[char]);
}

export function htmlTags(entity: TextEntity): [string, string] | undefined {
    switch (entity.type) {
        case "bold":
            return ["<strong>", "</strong>"];
        case "italic":
            return ["<em>", "</em>"];
        case "underline":
            return ["<u>", "</u>"];
        case "strike":
            return ["<del>", "</del>"];
        case "spoiler":
            return ["<tg-spoiler>", "</tg-spoiler>"];
        case "code":
            return ["<code>", "</code>"];
        case "pre":
            return entity.language
                ? [`<pre><code class="language-${escapeHtml(entity.language)}">`, "</code></pre>"]
                : ["<pre>", "</pre>"];
        case "textUrl":
            return [`<a href="${escapeHtml(entity.url)}">`, "</a>"];
        case "mentionName":
            return [`<a href="tg://user?id=${entity.userId}">`, "</a>"];
        case "customEmoji":
            return [`<tg-emoji emoji-id="${entity.documentId}">`, "</tg-emoji>"];
        case "blockquote":
            return [entity.collapsed ? "<blockquote expandable>" : "<blockquote>", "</blockquote>"];
        case "formattedDate": {
            const format = formatDateFormat(entity.format);
            return [`<tg-time unix="${entity.date}"${format ? ` format="${format}"` : ""}>`, "</tg-time>"];
        }
        default:
            return undefined;
    }
}

export function renderHtml(formatted: FormattedText): string {
    const { text } = formatted;
    const renderable = formatted.entities.filter(
        (entity) => entity.offset >= 0 && entityEnd(entity) <= text.length && htmlTags(entity) !== undefined
    );
    const stack: { end: number; close: string }[] = [];
    let html = "";
    let pos = 0;
    const closeUntil = (offset: number) => {
        while (stack.length && stack[stack.length - 1].end <= offset) {
            const top = stack.pop()!;
            html += escapeText(text.slice(pos, top.end)) + top.close;
            pos = top.end;
        }
    };
    for (const entity of fixEntities(removeEmptyEntities(renderable))) {
        const tags = htmlTags(entity);
        if (!tags) continue;
        closeUntil(entity.offset);
        html += escapeText(text.slice(pos, entity.offset)) + tags[0];
        pos = entity.offset;
        stack.push({ end: entityEnd(entity), close: tags[1] });
    }
    closeUntil(Infinity);
    return html + escapeText(text.slice(pos));
}
