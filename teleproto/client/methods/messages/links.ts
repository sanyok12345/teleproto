import { Api } from "../../../tl";
import { getPeerId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import bigInt = require("big-integer");
import { getCommentData, getMessages } from "./history";

interface ParsedMessageLink {
    username?: string;
    channelId?: string;
    msgId: number;
    thread?: number;
    comment?: number;
}

function toNumber(value: string | null): number | undefined {
    return value && /^\d+$/.test(value) ? parseInt(value, 10) : undefined;
}

function toUrl(link: string): URL | undefined {
    const address = link.trim();
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(address);
    try {
        return new URL(hasScheme ? address : `https://${address}`);
    } catch {
        return undefined;
    }
}

function parseAppLink({ host, pathname, searchParams: query }: URL): ParsedMessageLink | undefined {
    const msgId = toNumber(query.get("post"));
    if (msgId === undefined) return undefined;
    const position = { msgId, thread: toNumber(query.get("thread")), comment: toNumber(query.get("comment")) };
    const action = host || pathname.replace(/^\/+/, "");
    const username = query.get("domain");
    const channelId = query.get("channel");
    if (action === "resolve" && username) return { username, ...position };
    if (action === "privatepost" && channelId && toNumber(channelId)) return { channelId, ...position };
    return undefined;
}

function parseWebLink({ hostname, pathname, searchParams: query }: URL): ParsedMessageLink | undefined {
    if (!/^(t\.me|telegram\.me|telegram\.dog)$/i.test(hostname)) return undefined;
    const parts = pathname.split("/").filter(Boolean);
    if (parts[0] === "s") parts.shift();
    if (parts.length < 2) return undefined;
    const msgId = toNumber(parts[parts.length - 1]);
    if (msgId === undefined) return undefined;
    const isPrivate = parts[0] === "c";
    const path = isPrivate ? parts.slice(1) : parts;
    const position = {
        msgId,
        thread: toNumber(path.length >= 3 ? path[1] : query.get("thread")),
        comment: toNumber(query.get("comment")),
    };
    const [chat] = path;
    if (isPrivate) return path.length >= 2 && /^\d+$/.test(chat) ? { channelId: chat, ...position } : undefined;
    if (chat.startsWith("+") || chat.startsWith("joinchat")) return undefined;
    return { username: chat, ...position };
}

/** @hidden */
export function _parseMessageLink(link: string): ParsedMessageLink | undefined {
    const url = toUrl(link);
    return url && (url.protocol === "tg:" ? parseAppLink(url) : parseWebLink(url));
}

/** @hidden */
export async function getMessageByLink(
    client: TelegramClient,
    link: string
): Promise<Api.Message | undefined> {
    const parsed = _parseMessageLink(link);
    if (!parsed) throw new Error(`Cannot parse message link: ${link}`);
    const { username, channelId, msgId, comment } = parsed;
    const peer = await client.getInputEntity(
        channelId === undefined ? username! : getPeerId(new Api.PeerChannel({ channelId: bigInt(channelId) }))
    );
    const chat = comment === undefined ? peer : (await getCommentData(client, peer, msgId)).entity;
    const [message] = await getMessages(client, chat, { ids: comment ?? msgId });
    return message;
}
