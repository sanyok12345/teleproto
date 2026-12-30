import { Api } from "../../tl";
import { markdown } from "../../formatting/markdown";
import { fromApiEntities, toApiEntities } from "../../formatting/api";
import { unlinkEmails } from "./foundLinks";

export type messageEntities =
    | typeof Api.MessageEntityBold
    | typeof Api.MessageEntityItalic
    | typeof Api.MessageEntityStrike
    | typeof Api.MessageEntityCode
    | typeof Api.MessageEntityPre;

export const DEFAULT_DELIMITERS: {
    [key: string]: messageEntities;
} = {
    "**": Api.MessageEntityBold,
    __: Api.MessageEntityItalic,
    "~~": Api.MessageEntityStrike,
    "`": Api.MessageEntityCode,
    "```": Api.MessageEntityPre,
};

export class MarkdownParser {
    static parse(message: string): [string, Api.TypeMessageEntity[]] {
        const { text, entities } = markdown.parse(message);
        return [text, toApiEntities(unlinkEmails(text, entities))];
    }

    static unparse(text: string, entities: Api.TypeMessageEntity[] | undefined): string {
        if (!text) return text;
        return markdown.render({ text, entities: fromApiEntities(entities ?? []) });
    }
}
