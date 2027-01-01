/**
 * Helpers for Telegram rich messages (Layer 228): building
 * {@link Api.TypeInputRichMessage} inputs for sending, and rendering received
 * {@link Api.RichMessage} block trees to plain text, Markdown or HTML.
 *
 * Sending — the server parses HTML/Markdown for you:
 * ```ts
 * import { Rich } from "teleproto";
 * await client.sendMessage(chat, {
 *     richMessage: Rich.markdown("# Title\n\nHello **world**"),
 * });
 * ```
 *
 * Reading:
 * ```ts
 * if (message.richMessage) console.log(Rich.toMarkdown(message.richMessage));
 * ```
 */
import { Api } from "./tl/api";
import { unionId } from "./Helpers";
import { Buffer } from "./platform";

export {
    text,
    bold,
    italic,
    underline,
    strike,
    code,
    subscript,
    superscript,
    marked,
    spoiler,
    link,
    email,
    phone,
    mention,
    anchor,
    math,
    date,
    customEmoji,
    type RichTextLike,
    type RichDateOptions,
} from "./tl/custom/richText";

/**
 * Media referenced from HTML/Markdown content by id: map of id → uploaded
 * photo or document. Reference them from the content by that id
 * (e.g. `<img src="cover">` with `files: { cover: inputPhoto }`).
 */
export type RichFileMap = Record<
    string,
    Api.TypeInputPhoto | Api.TypeInputDocument
>;

/** Common options for the rich input factories. */
export interface RichInputOptions {
    /** Right-to-left layout. */
    rtl?: boolean;
    /** Disable automatic linking of URLs, emails and phone numbers. */
    noAutolink?: boolean;
    /** Media referenced from the content by id, see {@link RichFileMap}. */
    files?: RichFileMap;
}

function toRichFiles(files: RichFileMap | undefined): Api.TypeInputRichFile[] | undefined {
    const list = Object.entries(files ?? {}).map(([id, media]) =>
        media.SUBCLASS_OF_ID === unionId("InputPhoto")
            ? new Api.InputRichFilePhoto({ id, photo: media as Api.TypeInputPhoto })
            : new Api.InputRichFileDocument({ id, document: media as Api.TypeInputDocument })
    );
    return list.length ? list : undefined;
}

/** Builds a rich message from HTML. The server parses it into blocks. */
export function html(
    content: string,
    options: RichInputOptions = {}
): Api.InputRichMessageHTML {
    return new Api.InputRichMessageHTML({
        html: content,
        rtl: options.rtl,
        noautolink: options.noAutolink,
        files: toRichFiles(options.files),
    });
}

/** Builds a rich message from Markdown. The server parses it into blocks. */
export function markdown(
    content: string,
    options: RichInputOptions = {}
): Api.InputRichMessageMarkdown {
    return new Api.InputRichMessageMarkdown({
        markdown: content,
        rtl: options.rtl,
        noautolink: options.noAutolink,
        files: toRichFiles(options.files),
    });
}

/** Options for {@link blocks} — the raw PageBlock input variant. */
export interface RichBlocksOptions {
    /** Right-to-left layout. */
    rtl?: boolean;
    /** Disable automatic linking of URLs, emails and phone numbers. */
    noAutolink?: boolean;
    /** Photos referenced by `photoId` from within the blocks. */
    photos?: Api.TypeInputPhoto[];
    /** Documents referenced by `documentId` from within the blocks. */
    documents?: Api.TypeInputDocument[];
    /** Users referenced by `userId` from within the blocks. */
    users?: Api.TypeInputUser[];
}

/** Builds a rich message from a raw PageBlock tree. */
export function blocks(
    pageBlocks: Api.TypePageBlock[],
    options: RichBlocksOptions = {}
): Api.InputRichMessage {
    return new Api.InputRichMessage({
        blocks: pageBlocks,
        rtl: options.rtl,
        noautolink: options.noAutolink,
        photos: options.photos,
        documents: options.documents,
        users: options.users,
    });
}

type RenderMode = "text" | "md" | "html";

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function escapeMarkdown(text: string): string {
    return text.replace(/([\\`*_[\]|~])/g, "\\$1");
}

function escapeText(text: string, mode: RenderMode): string {
    if (mode === "html") return escapeHtml(text);
    return mode === "md" ? escapeMarkdown(text) : text;
}

function tagUnlessEmpty(tag: string, content: string): string {
    return content ? `<${tag}>${content}</${tag}>` : "";
}

function codeFence(source: string, shortest: number): string {
    let length = shortest;
    for (const [run] of source.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
    return "`".repeat(length);
}

function codeBlock(source: string, language?: string): string {
    const fence = codeFence(source, 3);
    return `${fence}${language || ""}\n${source}\n${fence}`;
}

function codeSpan(source: string): string {
    const fence = codeFence(source, 1);
    const pad = fence.length > 1 ? " " : "";
    return fence + pad + source + pad + fence;
}

function renderMath(source: string, mode: RenderMode): string {
    if (mode === "html") return `<code>${escapeHtml(source)}</code>`;
    return mode === "md" ? codeSpan(source) : source;
}

function buttonUrl(type: Api.TypeInlineButtonType): string | undefined {
    const isLink =
        type instanceof Api.InlineButtonTypeUrl ||
        type instanceof Api.InlineButtonTypeUrlAuth ||
        type instanceof Api.InputInlineButtonTypeUrlAuth ||
        type instanceof Api.InlineButtonTypeWebView;
    return isLink ? type.url : undefined;
}

function renderButton(button: Api.TextButton | Api.PageButton, mode: RenderMode): string {
    const inner = renderRichText(button.text, mode);
    const url = buttonUrl(button.type);
    if (mode === "html") return url ? `<a class="button" href="${escapeHtml(url)}">${inner}</a>` : `<button>${inner}</button>`;
    return mode === "md" && url ? `[${inner}](${url})` : inner;
}

function styleHtml(text: Api.TypeRichText, inner: string): string {
    if (text instanceof Api.TextBold) return `<b>${inner}</b>`;
    if (text instanceof Api.TextItalic) return `<i>${inner}</i>`;
    if (text instanceof Api.TextUnderline) return `<u>${inner}</u>`;
    if (text instanceof Api.TextStrike) return `<s>${inner}</s>`;
    if (text instanceof Api.TextFixed) return `<code>${inner}</code>`;
    if (text instanceof Api.TextMarked) return `<mark>${inner}</mark>`;
    if (text instanceof Api.TextSubscript) return `<sub>${inner}</sub>`;
    if (text instanceof Api.TextSuperscript) return `<sup>${inner}</sup>`;
    if (text instanceof Api.TextSpoiler) return `<span class="spoiler">${inner}</span>`;
    if (text instanceof Api.TextUrl) return `<a href="${escapeHtml(text.url)}">${inner}</a>`;
    if (text instanceof Api.TextEmail) return `<a href="mailto:${escapeHtml(text.email)}">${inner}</a>`;
    if (text instanceof Api.TextMentionName) return `<a href="tg://user?id=${text.userId}">${inner}</a>`;
    if (text instanceof Api.TextAnchor) return `<a id="${escapeHtml(text.name)}">${inner}</a>`;
    return inner;
}

function styleMarkdown(text: Api.TypeRichText, inner: string): string {
    if (text instanceof Api.TextBold) return `**${inner}**`;
    if (text instanceof Api.TextItalic) return `_${inner}_`;
    if (text instanceof Api.TextStrike) return `~~${inner}~~`;
    if (text instanceof Api.TextSpoiler) return `||${inner}||`;
    if (text instanceof Api.TextUrl) return `[${inner}](${text.url})`;
    return inner;
}

/** Renders a {@link Api.TypeRichText} tree to plain text, Markdown or HTML. */
export function renderRichText(text: Api.TypeRichText | undefined, mode: RenderMode = "text"): string {
    if (!text || text instanceof Api.TextEmpty) return "";
    if (text instanceof Api.TextPlain) return escapeText(text.text, mode);
    if (text instanceof Api.TextCustomEmoji) return escapeText(text.alt, mode);
    if (text instanceof Api.TextConcat) return text.texts.map((part) => renderRichText(part, mode)).join("");
    if (text instanceof Api.TextImage) return mode === "html" ? `<img data-document-id="${text.documentId}">` : "";
    if (text instanceof Api.TextMath) return renderMath(text.source, mode);
    if (text instanceof Api.TextButton) return renderButton(text, mode);
    if (text instanceof Api.TextFixed && mode === "md") return codeSpan(renderRichText(text.text));
    const inner = renderRichText(text.text, mode);
    if (mode === "html") return styleHtml(text, inner);
    return mode === "md" ? styleMarkdown(text, inner) : inner;
}

function renderCaption(caption: Api.TypePageCaption, mode: RenderMode): string {
    if (!(caption instanceof Api.PageCaption)) return "";
    return [renderRichText(caption.text, mode), renderRichText(caption.credit, mode)].filter(Boolean).join(" — ");
}

function renderHeading(level: number, text: Api.TypeRichText, mode: RenderMode): string {
    const inner = renderRichText(text, mode);
    if (mode === "html") return `<h${level}>${inner}</h${level}>`;
    return mode === "md" ? `${"#".repeat(level)} ${inner}` : inner;
}

function renderParagraph(htmlTag: string, text: Api.TypeRichText, mode: RenderMode): string {
    const inner = renderRichText(text, mode);
    return mode === "html" ? `<${htmlTag}>${inner}</${htmlTag}>` : inner;
}

function renderPreformatted(block: Api.PageBlockPreformatted, mode: RenderMode): string {
    if (mode === "html") return `<pre>${renderRichText(block.text, mode)}</pre>`;
    const source = renderRichText(block.text);
    return mode === "md" ? codeBlock(source, block.language) : source;
}

function renderQuote(inner: string, caption: string, mode: RenderMode): string {
    if (mode === "html") return `<blockquote>${inner}${tagUnlessEmpty("footer", caption)}</blockquote>`;
    if (mode !== "md") return caption ? `${inner} — ${caption}` : inner;
    const quoted = `> ${inner.replaceAll("\n", "\n> ")}`;
    return caption ? `${quoted}\n> — ${caption}` : quoted;
}

function renderDivider(mode: RenderMode): string {
    if (mode === "html") return "<hr>";
    return mode === "md" ? "---" : "———";
}

function markItem(marker: string, item: { checkbox?: boolean; checked?: boolean }, content: string, mode: RenderMode): string {
    const checkbox = item.checked ? "[x] " : "[ ] ";
    const inner = item.checkbox ? checkbox + content : content;
    if (mode === "html") return `<li>${inner}</li>`;
    const indent = " ".repeat(marker.length);
    return marker + (mode === "md" ? inner.replace(/\n(?=[^\n])/g, `\n${indent}`) : inner);
}

function renderListItem(item: Api.TypePageListItem, mode: RenderMode): string {
    if (item instanceof Api.PageListItemText) return markItem("- ", item, renderRichText(item.text, mode), mode);
    if (item instanceof Api.PageListItemBlocks) return markItem("- ", item, renderBlocks(item.blocks, mode), mode);
    return markItem("- ", {}, "", mode);
}

function renderOrderedItem(item: Api.TypePageListOrderedItem, position: number, mode: RenderMode): string {
    if (item instanceof Api.PageListOrderedItemText) return markItem(`${item.num ?? position}. `, item, renderRichText(item.text, mode), mode);
    if (item instanceof Api.PageListOrderedItemBlocks) return markItem(`${item.num ?? position}. `, item, renderBlocks(item.blocks, mode), mode);
    return markItem(`${position}. `, {}, "", mode);
}

function renderList(block: Api.PageBlockList, mode: RenderMode): string {
    const items = block.items.map((item) => renderListItem(item, mode));
    return mode === "html" ? `<ul>${items.join("")}</ul>` : items.join("\n");
}

function renderOrderedList(block: Api.PageBlockOrderedList, mode: RenderMode): string {
    const items = block.items.map((item, index) => renderOrderedItem(item, index + 1, mode));
    if (mode !== "html") return items.join("\n");
    const start = block.start == undefined ? "" : ` start="${block.start}"`;
    return `<ol${start}>${items.join("")}</ol>`;
}

function htmlCell(cell: Api.TypePageTableCell): string {
    const inner = renderRichText(cell.text, "html");
    const tag = cell.header ? "th" : "td";
    const colspan = cell.colspan ? ` colspan="${cell.colspan}"` : "";
    const rowspan = cell.rowspan ? ` rowspan="${cell.rowspan}"` : "";
    return `<${tag}${colspan}${rowspan}>${inner}</${tag}>`;
}

function markdownCell(content: string): string {
    return content.replace(/\n+/g, " ").replace(/(?<!\\)\|/g, "\\|");
}

function renderTable(block: Api.PageBlockTable, mode: RenderMode): string {
    const title = renderRichText(block.title, mode);
    if (mode === "html") {
        const rows = block.rows.map((row) => `<tr>${row.cells.map(htmlCell).join("")}</tr>`);
        return `${tagUnlessEmpty("p", title)}<table>${rows.join("")}</table>`;
    }
    const rows = block.rows.map((row) => row.cells.map((cell) => renderRichText(cell.text, mode)));
    if (mode !== "md" || !rows.length) return [title, ...rows.map((cells) => cells.join(" | "))].filter(Boolean).join("\n");
    const [header, ...body] = rows.map((cells) => cells.map(markdownCell));
    const lines = [header, header.map(() => "---"), ...body].map((cells) => `| ${cells.join(" | ")} |`);
    return (title ? `${title}\n` : "") + lines.join("\n");
}

function renderMedia(kind: string, htmlElement: string, block: { caption: Api.TypePageCaption }, mode: RenderMode): string {
    const caption = renderCaption(block.caption, mode);
    if (mode === "html") return `<figure>${htmlElement}${tagUnlessEmpty("figcaption", caption)}</figure>`;
    return caption ? `[${kind}: ${caption}]` : `[${kind}]`;
}

function renderAudio(block: Api.PageBlockAudio, mode: RenderMode): string {
    const audio = `<audio data-document-id="${block.audioId}"></audio>`;
    const isAlone = mode === "html" && !renderCaption(block.caption, mode);
    return isAlone ? audio : renderMedia("audio", audio, block, mode);
}

function renderGallery(block: Api.PageBlockCollage | Api.PageBlockSlideshow, mode: RenderMode): string {
    const inner = renderBlocks(block.items, mode);
    const caption = renderCaption(block.caption, mode);
    if (mode === "html") return `<div>${inner}${tagUnlessEmpty("figcaption", caption)}</div>`;
    return [inner, caption].filter(Boolean).join("\n");
}

function renderDetails(block: Api.PageBlockDetails, mode: RenderMode): string {
    const title = renderRichText(block.title, mode);
    const inner = renderBlocks(block.blocks, mode);
    if (mode === "html") return `<details${block.open ? " open" : ""}><summary>${title}</summary>${inner}</details>`;
    return [title, inner].filter(Boolean).join("\n");
}

function renderButtonRow(block: Api.PageBlockButtonRow, mode: RenderMode): string {
    const buttons = block.buttons.map((button) => (button instanceof Api.PageButton ? renderButton(button, mode) : "")).filter(Boolean);
    return mode === "html" ? `<div class="buttons">${buttons.join("")}</div>` : buttons.join(" ");
}

function renderContent(block: Api.TypePageBlock, mode: RenderMode): string {
    const content = block as { text?: Api.TypeRichText; blocks?: Api.TypePageBlock[]; items?: Api.TypePageBlock[] };
    if (content.text && typeof content.text === "object") return renderRichText(content.text, mode);
    if (Array.isArray(content.blocks)) return renderBlocks(content.blocks, mode);
    return Array.isArray(content.items) ? renderBlocks(content.items, mode) : "";
}

function renderBlock(block: Api.TypePageBlock, mode: RenderMode): string {
    if (block instanceof Api.PageBlockTitle || block instanceof Api.PageBlockHeading1) return renderHeading(1, block.text, mode);
    if (block instanceof Api.PageBlockSubtitle || block instanceof Api.PageBlockHeading2) return renderHeading(2, block.text, mode);
    if (block instanceof Api.PageBlockHeader || block instanceof Api.PageBlockHeading3) return renderHeading(3, block.text, mode);
    if (block instanceof Api.PageBlockSubheader || block instanceof Api.PageBlockHeading4) return renderHeading(4, block.text, mode);
    if (block instanceof Api.PageBlockHeading5) return renderHeading(5, block.text, mode);
    if (block instanceof Api.PageBlockHeading6) return renderHeading(6, block.text, mode);
    if (block instanceof Api.PageBlockParagraph || block instanceof Api.PageBlockKicker) return renderParagraph("p", block.text, mode);
    if (block instanceof Api.PageBlockFooter) return renderParagraph("footer", block.text, mode);
    if (block instanceof Api.PageBlockPreformatted) return renderPreformatted(block, mode);
    if (block instanceof Api.PageBlockMath) return mode === "md" ? codeBlock(block.source) : renderMath(block.source, mode);
    if (block instanceof Api.PageBlockBlockquote || block instanceof Api.PageBlockPullquote) {
        return renderQuote(renderRichText(block.text, mode), renderRichText(block.caption, mode), mode);
    }
    if (block instanceof Api.PageBlockBlockquoteBlocks) {
        return renderQuote(renderBlocks(block.blocks, mode), renderRichText(block.caption, mode), mode);
    }
    if (block instanceof Api.PageBlockDivider) return renderDivider(mode);
    if (block instanceof Api.PageBlockAnchor) return mode === "html" ? `<a id="${escapeHtml(block.name)}"></a>` : "";
    if (block instanceof Api.PageBlockList) return renderList(block, mode);
    if (block instanceof Api.PageBlockOrderedList) return renderOrderedList(block, mode);
    if (block instanceof Api.PageBlockTable) return renderTable(block, mode);
    if (block instanceof Api.PageBlockPhoto) return renderMedia("photo", `<img data-photo-id="${block.photoId}">`, block, mode);
    if (block instanceof Api.PageBlockVideo) return renderMedia("video", `<video data-document-id="${block.videoId}"></video>`, block, mode);
    if (block instanceof Api.PageBlockDocument) return renderMedia("document", `<a data-document-id="${block.documentId}"></a>`, block, mode);
    if (block instanceof Api.PageBlockAudio) return renderAudio(block, mode);
    if (block instanceof Api.PageBlockCollage || block instanceof Api.PageBlockSlideshow) return renderGallery(block, mode);
    if (block instanceof Api.PageBlockCover) return renderBlock(block.cover, mode);
    if (block instanceof Api.PageBlockDetails) return renderDetails(block, mode);
    if (block instanceof Api.PageBlockAuthorDate) return renderRichText(block.author, mode);
    if (block instanceof Api.PageBlockButtonRow) return renderButtonRow(block, mode);
    return renderContent(block, mode);
}

/** @hidden */
export function renderBlocks(pageBlocks: Api.TypePageBlock[], mode: RenderMode): string {
    const parts = pageBlocks.map((block) => renderBlock(block, mode)).filter((part) => part !== "");
    return parts.join(mode === "html" ? "" : "\n\n");
}

type RichSource = Api.RichMessage | Api.TypePageBlock[];

function blocksOf(source: RichSource): Api.TypePageBlock[] {
    return Array.isArray(source) ? source : source.blocks;
}

/** Renders a rich message to plain text. */
export function toPlainText(source: RichSource): string {
    return renderBlocks(blocksOf(source), "text");
}

/** Renders a rich message to Markdown. */
export function toMarkdown(source: RichSource): string {
    return renderBlocks(blocksOf(source), "md");
}

/** Renders a rich message to HTML. Media are emitted as tags with `data-photo-id`/`data-document-id` attributes pointing into `richMessage.photos`/`documents`. */
export function toHtml(source: RichSource): string {
    return renderBlocks(blocksOf(source), "html");
}

/** A button found inside a received {@link Api.RichMessage}, in document order. */
export interface RichButton {
    text: string;
    data?: Buffer;
    url?: string;
    disabled: boolean;
    style?: {
        bgPrimary?: boolean;
        bgDanger?: boolean;
        bgSuccess?: boolean;
        link?: boolean;
    };
}

/**
 * Collects every button inside a received rich message. Senders commonly place
 * pills as inline {@link Api.TextButton} nodes inside paragraphs/concatenations
 * rather than as {@link Api.PageBlockButtonRow} blocks; the text renderers
 * flatten those to labels, so callback data and styles are only reachable
 * through this walker.
 */
export function collectButtons(source: RichSource): RichButton[] {
    const out: RichButton[] = [];
    const walk = (node: unknown): void => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        const obj = node as { className?: string } & Record<string, unknown>;
        if (obj.className === "TextButton" || obj.className === "PageButton") {
            const button = node as Api.TextButton;
            const type = button.type as
                | Api.InlineButtonTypeCallback
                | Api.InlineButtonTypeUrl
                | Api.InlineButtonTypeDisabled
                | undefined;
            out.push({
                text: renderRichText(button.text, "text"),
                data:
                    type && type.className === "InlineButtonTypeCallback"
                        ? (type as Api.InlineButtonTypeCallback).data
                        : undefined,
                url:
                    type && type.className === "InlineButtonTypeUrl"
                        ? (type as Api.InlineButtonTypeUrl).url
                        : undefined,
                disabled: type?.className === "InlineButtonTypeDisabled",
                style: button.style
                    ? {
                          bgPrimary: !!button.style.bgPrimary,
                          bgDanger: !!button.style.bgDanger,
                          bgSuccess: !!button.style.bgSuccess,
                          link: !!button.style.link,
                      }
                    : undefined,
            });
            return;
        }
        for (const key of Object.keys(obj)) {
            if (key[0] === "_") continue;
            walk(obj[key]);
        }
    };
    walk(_blocksOf(source));
    return out;
}
