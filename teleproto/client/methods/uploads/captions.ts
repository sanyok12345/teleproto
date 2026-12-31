import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { _parseMessageText, _prepareText } from "../messageParse";
import type { SendOptions } from "./sendOptions";

export type FormattedCaption = [text: string, entities: Api.TypeMessageEntity[]];

export function formatCaption(client: TelegramClient, { caption, formattingEntities, parseMode }: SendOptions): Promise<FormattedCaption> {
    const text = (Array.isArray(caption) ? caption[0] : caption) || "";
    return formattingEntities == undefined ? _parseMessageText(client, text, parseMode) : _prepareText(client, text, formattingEntities);
}

export async function formatCaptions(client: TelegramClient, { caption, formattingEntities, parseMode }: SendOptions): Promise<FormattedCaption[]> {
    const captions = Array.isArray(caption) ? caption : [caption || ""];
    const formatted: FormattedCaption[] = [];
    for (const [index, text] of captions.entries()) {
        const entities = index === 0 ? formattingEntities : undefined;
        formatted.push(entities ? await _prepareText(client, text || "", entities) : await _parseMessageText(client, text, parseMode));
    }
    return formatted;
}
