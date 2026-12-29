import type { Api } from "../tl";
import { BadRequestError } from "./RPCBaseErrors";

/** Telegram accepted a message but did not return it. If {@link maybeSent} is `true`, it may be in the chat: do not send it again. */
export class MessageNotConfirmedError extends BadRequestError {
    readonly maybeSent: boolean;
    readonly messageId?: number;
    readonly cause?: unknown;

    constructor(request: Api.AnyRequest, maybeSent: boolean, messageId?: number, cause?: unknown) {
        super(
            maybeSent
                ? "Telegram did not confirm the message, it may be in the chat"
                : "Telegram did not create the message or deleted it at once",
            request,
            400
        );
        this.errorMessage = maybeSent ? "MESSAGE_NOT_CONFIRMED" : "MESSAGE_NOT_SENT";
        this.maybeSent = maybeSent;
        this.messageId = messageId;
        this.cause = cause;
    }
}
