import type { MessageIDLike } from "../define";
import { castError } from "../errors/castError";
import { unionId } from "../Helpers";
import { Api } from "../tl/api";

/** Similar to {@link getInputPeer}, but for input messages. */
export function getInputMessage(message: any): Api.InputMessageID {
    if (typeof message === "number") return new Api.InputMessageID({ id: message });
    if (message === undefined) throw castError(message, "InputMessage");
    if (message.SUBCLASS_OF_ID === unionId("InputMessage")) return message;
    if (message.SUBCLASS_OF_ID === unionId("Message")) return new Api.InputMessageID({ id: message.id });
    throw castError(message, "InputMessage");
}

/** @hidden */
export function isPosted(message: { isScheduled?: boolean; quickReplyShortcutId?: number }): boolean {
    return !message.isScheduled && !message.quickReplyShortcutId;
}

export function getMessageId(
    message: number | Api.TypeMessage | MessageIDLike | undefined
): number | undefined {
    if (!message) return undefined;
    if (typeof message === "number") return message;
    if (message.SUBCLASS_OF_ID === unionId("Message") || "id" in message) return (message as { id: number }).id;
    throw new Error(`Invalid message type: ${message.constructor.name}`);
}

/** @hidden */
export function getReplyId(message: MessageIDLike | undefined, shortcut?: unknown): number | undefined {
    const { isScheduled, quickReplyShortcutId } = (message ?? {}) as Api.Message;
    return isScheduled || (quickReplyShortcutId && !shortcut) ? undefined : getMessageId(message);
}

/** @hidden */
export function isMessage(message: Api.TypeMessage): message is Api.Message | Api.MessageService {
    return message instanceof Api.Message || message instanceof Api.MessageService;
}
