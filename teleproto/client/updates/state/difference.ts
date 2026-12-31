import { isMessage } from "../../../messages/messageIds";
import { Api } from "../../../tl";
import type { ReceivedUpdate } from "./UpdateEnvelope";
import { isCommonPtsUpdate } from "./updateKinds";

export type OwnMessageIds = ReadonlySet<number | undefined>;

function messageIdOf(update: unknown): number | undefined {
    if (update instanceof Api.UpdateShortSentMessage) return update.id;
    const isNew = update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage;
    return isNew ? update.message.id : undefined;
}

export function firstMessageId(held: ReceivedUpdate[]): number {
    return Math.min(...held.flatMap(({ update }) => messageIdOf(update) ?? []));
}

export function ownMessageIds(held: ReceivedUpdate[]): OwnMessageIds {
    return new Set(held.filter(({ noDispatch }) => noDispatch).map(({ update }) => messageIdOf(update)));
}

function comesFirst(update: Api.TypeUpdate): boolean {
    return update instanceof Api.UpdateMessageID || update instanceof Api.UpdateEncryption || update instanceof Api.UpdateFolderPeers;
}

export function updatesOfDifference(diff: Api.updates.Difference | Api.updates.DifferenceSlice, own: OwnMessageIds): Api.TypeUpdate[] {
    const messages = diff.newMessages.filter(isMessage).filter(({ id }) => !own.has(id));
    return [
        ...diff.otherUpdates.filter(comesFirst),
        ...messages.map((message) => new Api.UpdateNewMessage({ message, pts: 0, ptsCount: 0 })),
        ...diff.newEncryptedMessages.map((message) => new Api.UpdateNewEncryptedMessage({ message, qts: 0 })),
        ...diff.otherUpdates.filter((update) => !comesFirst(update)),
    ];
}

export function onlyUpdateAfter(pts: number, diff: Api.updates.TypeDifference): Api.TypeUpdate | undefined {
    if (!(diff instanceof Api.updates.Difference || diff instanceof Api.updates.DifferenceSlice)) return undefined;
    const updates = [
        ...diff.newMessages.filter(isMessage).map((message) => new Api.UpdateNewMessage({ message, pts: pts + 1, ptsCount: 1 })),
        ...diff.otherUpdates.filter(isCommonPtsUpdate),
    ];
    return updates.length === 1 ? updates[0] : undefined;
}
