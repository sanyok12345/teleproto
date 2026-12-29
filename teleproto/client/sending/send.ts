import { MessageNotConfirmedError } from "../../errors";
import { sleep } from "../../Helpers";
import { Api } from "../../tl";
import * as utils from "../../Utils";
import { isUnsure } from "../rpc/invoke";
import type { TelegramClient } from "../TelegramClient";
import { describeReply } from "./describeReply";
import { SentMessages, type SendRequest } from "./SentMessages";
import { shortSentMessage } from "./shortSentMessage";

const SEARCH_TIME_MS = 10_000;
const SEARCH_BY_ID_DELAY_MS = 1_000;
const CLOCK_TOLERANCE_S = 60;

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
    if (chatOf(request) instanceof Api.InputPeerSelf) await client.getMe(true).catch(() => {});
    const difference = isPosted ? differenceFromNow(client, chatOf(request)) : undefined;
    let reply: Api.TypeUpdates;
    try {
        reply = await client.invoke(request);
    } catch (error) {
        if (!difference || !isUnsure(error)) throw error;
        const sent = new SentMessages(client, request, chatOf(request));
        await search(client, sent, chatOf(request), difference).catch(() => {});
        if (sent.isEmpty) throw error;
        return hand(client, sent.list);
    }
    const chat = chatOf(request);
    if (reply instanceof Api.UpdateShortSentMessage && request instanceof Api.messages.SendMessage) {
        return hand(client, [shortSentMessage(client, request, reply, chat)]);
    }
    const sent = new SentMessages(client, request, chat).read(reply);
    const { missing, list, goneIds } = sent;
    if (missing) {
        client._log.warn(`${request.className}: ${missing} of ${list.length} messages are not in the reply (${describeReply(reply)})`);
    }
    if (!sent.isEmpty) return hand(client, list);
    if (goneIds.length) throw new MessageNotConfirmedError(request, false, goneIds[0]);
    let cause: unknown;
    try {
        if (isPosted) await search(client, sent, chat, difference, (reply as Api.Updates).date);
    } catch (error) {
        cause = error;
    }
    if (!sent.isEmpty) return hand(client, sent.list);
    const isGone = sent.ids.length > 0 && sent.goneIds.length > 0;
    throw new MessageNotConfirmedError(request, !isGone, sent.ids[0], cause);
}
