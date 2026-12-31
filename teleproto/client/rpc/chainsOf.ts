import { Api } from "../../tl";
import * as utils from "../../Utils";
import { peerOf } from "../sending/chatPeer";
import type { TelegramClient } from "../TelegramClient";

const TEXTS = "texts";
const FILES = "files";
const QUICK_REPLIES = "quick replies";

const FILE_MEDIA = new Set([
    "InputMediaUploadedPhoto",
    "InputMediaPhoto",
    "InputMediaPhotoExternal",
    "InputMediaUploadedDocument",
    "InputMediaDocument",
    "InputMediaDocumentExternal",
    "InputMediaInvoice",
    "InputMediaPaidMedia",
]);

const KINDS_OF_REQUEST = new Map([
    ["messages.SendMessage", [TEXTS]],
    ["messages.SendBotRequestedPeer", [TEXTS]],
    ["messages.SendScreenshotNotification", [TEXTS]],
    ["ephemeral.SendMessage", [TEXTS]],
    ["messages.SendMultiMedia", [FILES]],
    ["messages.ForwardMessages", [TEXTS, FILES]],
    ["messages.SendInlineBotResult", [TEXTS, FILES]],
    ["messages.SendScheduledMessages", [TEXTS, FILES]],
    ["messages.SendQuickReplyMessages", [TEXTS, FILES]],
    ["messages.StartBot", [TEXTS, FILES]],
    ["messages.SaveDefaultSendAs", [FILES, TEXTS]],
]);

type ChatRequest = Partial<Pick<Api.messages.SendMessage, "peer" | "quickReplyShortcut"> & Pick<Api.messages.ForwardMessages, "toPeer">>;

function kindsOf(request: Api.AnyRequest): string[] | undefined {
    if (!(request instanceof Api.messages.SendMedia)) return KINDS_OF_REQUEST.get(request.className);
    return [FILE_MEDIA.has(request.media.className) ? FILES : TEXTS];
}

export function chainsOf(client: TelegramClient, request: Api.AnyRequest): string[] {
    const isForBusiness = request instanceof Api.InvokeWithBusinessConnection;
    const sending = isForBusiness ? request.query : request;
    const kinds = kindsOf(sending as Api.AnyRequest);
    if (!kinds) return [];
    const { peer, toPeer = peer, quickReplyShortcut } = sending as ChatRequest;
    if (quickReplyShortcut) return [QUICK_REPLIES];
    const chat = peerOf(client, toPeer!);
    const name = chat ? utils.getPeerId(chat) : "me";
    return isForBusiness ? [name] : kinds.map((kind) => `${name} ${kind}`);
}
