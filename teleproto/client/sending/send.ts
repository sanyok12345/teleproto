import { sleep } from "../../Helpers";
import { Api } from "../../tl";
import * as utils from "../../Utils";
import { RandomIdDuplicateError, TimedOutError } from "../../errors";
import type { TelegramClient } from "../TelegramClient";
import { describeReply } from "./describeReply";
import { SentMessages, type SendRequest } from "./SentMessages";
import { shortSentMessage } from "./shortSentMessage";

const SEARCH_TIME_MS = 10_000;
const SEARCH_BY_ID_DELAY_MS = 1_000;
const CLOCK_TOLERANCE_S = 60;
const NOT_CREATED = "Telegram did not create the message or deleted it at once";
const NOT_CONFIRMED = "Telegram did not confirm the message, it may be in the chat: do not send it again";

type Difference = Api.updates.GetDifference | Api.updates.GetChannelDifference;

function chatOf(request: SendRequest): Api.TypeInputPeer {
    return (request instanceof Api.messages.ForwardMessages ? request.toPeer : request.peer) as Api.TypeInputPeer;
}

function channelOf(chat: Api.TypeInputPeer): Api.TypeInputChannel | undefined {
    const isChannel = chat instanceof Api.InputPeerChannel || chat instanceof Api.InputPeerChannelFromMessage;
    return isChannel ? utils.getInputChannel(chat) : undefined;
}

function differenceFromNow(client: TelegramClient, chat: Api.TypeInputPeer): Difference | undefined {
    const { state } = client.updateManager;
    const channel = channelOf(chat);
    if (!channel) return state && new Api.updates.GetDifference({ pts: state.pts, qts: state.qts, date: state.date });
    const pts = client.updateManager.channelPts((channel as Api.InputChannel).channelId.toString());
    const filter = new Api.ChannelMessagesFilterEmpty();
    return pts ? new Api.updates.GetChannelDifference({ force: true, channel, filter, pts, limit: 100 }) : undefined;
}

function moveOn(request: Difference, answer: object): boolean {
    if (answer instanceof Api.updates.DifferenceSlice) {
        const { pts, qts, date } = answer.intermediateState;
        Object.assign(request, { pts, qts, date });
        return true;
    }
    if (!(answer instanceof Api.updates.ChannelDifference) || answer.final) return false;
    request.pts = answer.pts;
    return true;
}

async function search(
    client: TelegramClient,
    sent: SentMessages,
    chat: Api.TypeInputPeer,
    difference?: Difference,
    sentAt = 0
): Promise<void> {
    const endsAt = Date.now() + SEARCH_TIME_MS;
    const ask = <R extends Api.AnyRequest>(request: R) =>
        client.invoke(request, undefined, { timeout: Math.max(1, endsAt - Date.now()) });
    while (difference) {
        const answer = await ask(difference);
        if (!sent.read(answer).missing || !moveOn(difference, answer)) break;
    }
    const id = sent.unreadIds.map((unread) => new Api.InputMessageID({ id: unread }));
    if (!id.length) return;
    await sleep(SEARCH_BY_ID_DELAY_MS);
    const channel = channelOf(chat);
    const { messages } = (await ask(
        channel ? new Api.channels.GetMessages({ channel, id }) : new Api.messages.GetMessages({ id })
    )) as Api.messages.Messages;
    sent.read({ messages: messages.filter((message) => !((message as Api.Message).date < sentAt - CLOCK_TOLERANCE_S)) });
}

function hand(client: TelegramClient, list: (Api.Message | undefined)[]): (Api.Message | undefined)[] {
    for (const message of list) if (message) client.updateManager.remember(message);
    return list;
}

export async function send(client: TelegramClient, request: SendRequest): Promise<(Api.Message | undefined)[]> {
    const isPosted = !request.scheduleDate && !request.quickReplyShortcut;
    const difference = isPosted ? differenceFromNow(client, chatOf(request)) : undefined;
    let reply: Api.TypeUpdates;
    try {
        reply = await client.invoke(request);
    } catch (error) {
        const mayBePosted = error instanceof RandomIdDuplicateError || error instanceof TimedOutError;
        if (!mayBePosted || !difference) throw error;
        const found = new SentMessages(client, request, chatOf(request));
        await search(client, found, chatOf(request), difference).catch(() => {});
        if (found.isEmpty) throw error;
        return hand(client, found.list);
    }
    const chat = chatOf(request);
    if (reply instanceof Api.UpdateShortSentMessage && request instanceof Api.messages.SendMessage) {
        if (chat instanceof Api.InputPeerSelf) await client.getMe(true).catch(() => {});
        return hand(client, [shortSentMessage(client, request, reply, chat)]);
    }
    const sent = new SentMessages(client, request, chat).read(reply, true);
    const { missing, list } = sent;
    if (missing) {
        client._log.warn(`${request.className}: ${missing} of ${list.length} messages are not in the reply (${describeReply(reply)})`);
    }
    if (isPosted && sent.isEmpty && !sent.goneIds.length) {
        await search(client, sent, chat, difference, (reply as Api.Updates).date).catch((error) =>
            client._log.debug(`${request.className}: cannot look for the message: ${error}`)
        );
    }
    if (sent.goneIds.length) client._log.warn(`${request.className}: ${NOT_CREATED}`);
    else if (sent.isEmpty) client._log.warn(`${request.className}: ${NOT_CONFIRMED}`);
    return hand(client, sent.list);
}
