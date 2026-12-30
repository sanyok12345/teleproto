import type { Api } from "../../tl";
import { html } from "../../formatting/html";
import { decodeReferences, parseHtml, readAttributes } from "../../formatting/html/parseHtml";
import { HTML_ESCAPES, escapeHtml, htmlTags } from "../../formatting/html/renderHtml";
import { fromApiEntities, toApiEntities } from "../../formatting/api";
import { linkFoundUrls, unlinkEmails } from "./foundLinks";

interface OpenTag {
    readonly name: string;
    readonly start: number;
    readonly entity?: Api.TypeMessageEntity;
}

export class HTMLParser {
    /** @deprecated Will be removed in a future release. */
    static readonly _tag = /<(\/?)([a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
    /** @deprecated Will be removed in a future release. */
    static readonly _ref = /&(#x?[0-9a-f]+;?|[a-z][a-z0-9]*;?)/gi;
    /** @deprecated Will be removed in a future release. */
    static readonly _attr = /([a-z0-9-]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s/>]+))?/gi;
    /** @deprecated Will be removed in a future release. */
    static readonly _esc: Record<string, string> = { ...HTML_ESCAPES };

    static parse(source: string): [string, Api.TypeMessageEntity[]] {
        const { text, entities } = html.parse(source);
        return [text, toApiEntities(unlinkEmails(text, entities))];
    }

    static unparse(text: string, entities?: Api.TypeMessageEntity[], _offset?: number, _length?: number): string {
        if (!text) return text;
        return html.render({ text, entities: linkFoundUrls(text, fromApiEntities(entities ?? [])) });
    }

    /** @deprecated Will be removed in a future release. */
    static _decode(text: string): string {
        return decodeReferences(text);
    }

    /** @deprecated Will be removed in a future release. */
    static _escapeHtml(text: string): string {
        return escapeHtml(text);
    }

    /** @deprecated Will be removed in a future release. */
    static _readAttributes(source: string): Record<string, string> {
        return Object.fromEntries(readAttributes(`${source}>`, 0)?.attributes ?? []);
    }

    /** @deprecated Will be removed in a future release. */
    static _entityFor(
        name: string,
        attrs: Record<string, string>,
        offset: number,
        _stack: OpenTag[]
    ): Api.TypeMessageEntity | undefined {
        const attributes = Object.entries(attrs)
            .map(([key, value]) => ` ${key}="${escapeHtml(value)}"`)
            .join("");
        const [entity] = toApiEntities(parseHtml(`<${name}${attributes}>x</${name}>`).entities);
        if (!entity) return undefined;
        entity.offset = offset;
        entity.length = 0;
        return entity;
    }

    /** @deprecated Will be removed in a future release. */
    static _markupFor(entity: Api.TypeMessageEntity, text: string): readonly [string, string] | null {
        const [converted] = linkFoundUrls(text, fromApiEntities([entity]));
        return (converted && htmlTags(converted)) ?? null;
    }
}
