import type { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { _parseMessageText, _prepareText } from "../messageParse";
import { RichContent } from "../../../tl/custom/RichContent";
import type { SendMessageParams } from "./sending";

export function toRichMessage(value: Api.TypeInputRichMessage | RichContent | undefined): Api.TypeInputRichMessage | undefined {
    return value instanceof RichContent ? value.build() : value;
}

export function formatText(
    client: TelegramClient,
    text: string | undefined,
    parseMode: SendMessageParams["parseMode"],
    entities?: Api.TypeMessageEntity[]
): Promise<[string | undefined, Api.TypeMessageEntity[]]> {
    if (entities == undefined) return _parseMessageText(client, text || "", parseMode);
    return text ? _prepareText(client, text, entities) : Promise.resolve([text, entities]);
}
