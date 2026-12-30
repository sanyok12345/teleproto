import type { Api } from "../../tl";
import { markdownV2 } from "../../formatting/markdownV2";
import { fromApiEntities, toApiEntities } from "../../formatting/api";
import { linkFoundUrls, unlinkEmails } from "./foundLinks";

export class MarkdownV2Parser {
    static parse(message: string): [string, Api.TypeMessageEntity[]] {
        const { text, entities } = markdownV2.parse(message);
        return [text, toApiEntities(unlinkEmails(text, entities))];
    }

    static unparse(text: string, entities: Api.TypeMessageEntity[] | undefined): string {
        if (!text) return text;
        return markdownV2.render({ text, entities: linkFoundUrls(text, fromApiEntities(entities ?? [])) });
    }
}
