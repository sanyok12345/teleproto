import bigInt from "big-integer";
import type { AuthKey } from "../../../crypto/AuthKey";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import { buildBindTempAuthKeyRequest } from "../../mtproto/keyExchange/bindTemporaryKey";
import { LinkFault } from "../../mtproto/LinkFault";
import type { SessionLink } from "../link/SessionLink";
import { RequestState } from "../requests/RequestState";
import type { SessionParts } from "../SessionParts";
import type { TemporaryKey } from "./TemporaryKey";
import type { KeyHome } from "./WorkingKey";

export class BindingRefusedError extends LinkFault {
    readonly isAboutKey: boolean;

    constructor(readonly answer: unknown) {
        super(`The server did not bind a temporary key: ${answer instanceof Error ? answer.message : answer}`, { sparesAddress: true });
        this.isAboutKey = (answer as { errorMessage?: string } | undefined)?.errorMessage === "ENCRYPTED_MESSAGE_INVALID";
    }
}

class BindingRequest extends RequestState {
    constructor(
        private readonly permanent: AuthKey,
        private readonly temporary: TemporaryKey,
        private readonly session: { readonly id: bigint }
    ) {
        const { expiresAt } = temporary;
        super(new Api.auth.BindTempAuthKey({ permAuthKeyId: permanent.keyId!, nonce: bigInt.zero, expiresAt, encryptedMessage: Buffer.alloc(0) }));
    }

    body(msgId: MsgId): Buffer {
        const { permanent, temporary: { authKey, expiresAt }, session } = this;
        return buildBindTempAuthKeyRequest(permanent, authKey, bigInt(session.id), bigInt(msgId), expiresAt).getBytes();
    }
}

export class KeyOpening {
    private subject?: KeyHome;

    constructor(private readonly parts: Pick<SessionParts, "dc" | "state" | "keys" | "book" | "login" | "events">) {}

    ask() {
        const { dc, state, keys, book } = this.parts;
        const subject = keys.isOpen ? undefined : keys.needsProof ? dc : state.temporary;
        if (subject === this.subject) return;
        this.subject = subject;
        book.ask(subject && this.question());
    }

    async finish(link: SessionLink): Promise<boolean> {
        const { book, keys } = this.parts;
        const { question } = book;
        if (!question) return true;
        await Promise.race([question.promise.catch(() => {}), link.closed]);
        if (!question.isSettled) return false;
        const answer = await question.promise.catch((error) => error);
        this.subject = undefined;
        book.ask(undefined);
        if (keys.needsProof) {
            keys.proven();
            link.close("restart");
        } else if (answer === true) this.bound();
        else link.close("fault", new BindingRefusedError(answer));
        if (link.isClosed) return false;
        link.wake();
        return true;
    }

    private bound() {
        const { state, keys, login, events } = this.parts;
        keys.bound(performance.now());
        events.temporaryKeyBound(state.temporary!.authKey, login.accepted());
    }

    private question(): RequestState {
        const { keys, dc, state } = this.parts;
        return keys.needsProof ? new RequestState(new Api.help.GetNearestDc()) : new BindingRequest(dc.authKey, state.temporary!, state);
    }
}
