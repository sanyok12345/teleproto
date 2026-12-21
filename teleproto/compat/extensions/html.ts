import type { Api } from "../../tl";
import { html } from "../../formatting/html";
import { fromApiEntities, toApiEntities } from "../../formatting/api";

export class HTMLParser {
    static parse(source: string): [string, Api.TypeMessageEntity[]] {
        const { text, entities } = html.parse(source);
        return [text, toApiEntities(entities)];
    }

    static unparse(text: string, entities?: Api.TypeMessageEntity[], _offset?: number, _length?: number): string {
        if (!text) return text;
        return html.render({ text, entities: fromApiEntities(entities ?? []) });
    }
}
