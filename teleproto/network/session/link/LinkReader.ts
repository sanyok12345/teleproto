import type { RPCError } from "../../../errors";
import type { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { Reader } from "../../../tl/binary/Reader";
import { readBody } from "../../../tl/core";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import { MessageRouter, type UpdateTarget } from "../../mtproto/incoming/MessageRouter";
import { RpcAnswers, type AnswerTarget } from "../../mtproto/incoming/RpcAnswers";
import { ServiceMessages, type ServiceTarget } from "../../mtproto/incoming/ServiceMessages";
import { LinkFault } from "../../mtproto/LinkFault";
import type { WorkingKey } from "../keys/WorkingKey";
import type { RequestState } from "../requests/RequestState";
import type { SessionParts } from "../SessionParts";
import type { LinkCloseReason } from "./LinkClose";

const HEADER_ERRORS = new Set(["CONNECTION_NOT_INITED", "CONNECTION_LAYER_INVALID"]);
const SIGN_IN_STEPS = new Set(["SESSION_PASSWORD_NEEDED", "SIM_BIND_REQUIRED"]);
const LONGEST_PAUSES_S = 60;
const LONGEST_PAUSES_FOR_BOTS_S = 8;

export interface ReaderParts extends Pick<SessionParts, "dc" | "state" | "book" | "events" | "keys" | "login" | "activity" | "options"> {
    readonly key: WorkingKey;
    close(reason: LinkCloseReason, error?: unknown): void;
}

function isSignIn(answer: unknown): boolean {
    return answer instanceof Api.auth.Authorization || answer instanceof Api.auth.LoginTokenSuccess || answer instanceof Api.auth.SentCodeSuccess;
}

function parse(body: Buffer): unknown {
    try {
        return readBody(new Reader(body), body.length);
    } catch (error) {
        throw new LinkFault(`Damaged message: ${error}`);
    }
}

export class LinkReader implements AnswerTarget<RequestState>, UpdateTarget {
    private readonly router: MessageRouter;

    constructor(
        private readonly parts: ReaderParts,
        notices: ServiceTarget,
        private readonly onPacket: (now: number) => void
    ) {
        const { key, state, options } = parts;
        const answers = new RpcAnswers(this, state.acks, state.clock);
        const service = new ServiceMessages(notices, key.salts, state.clock, options.logger);
        this.router = new MessageRouter(state.acks, answers, service, this);
    }

    receive(data: Buffer, now: number) {
        const { key, state } = this.parts;
        const packet = key.cipher.open(data);
        if (!state.check.accept(packet, state.id, now)) return state.acks.add(packet.msgId, now);
        this.onPacket(now);
        this.router.route(packet.msgId, packet.seqNo, parse(packet.body), now);
    }

    takeAnswered(msgId: MsgId): RequestState | undefined {
        return this.parts.book.takeAnswered(msgId);
    }

    wasCancelled(msgId: MsgId): boolean {
        return this.parts.book.wasCancelled(msgId);
    }

    onSuccess(answer: unknown, now: number) {
        const { dc, key, keys, activity } = this.parts;
        key.answered(now);
        if (isSignIn(answer)) dc.authorized = true;
        keys.worked(now);
        activity.use(now);
    }

    onError(request: RequestState, error: RPCError) {
        const { key, keys, book, close } = this.parts;
        if (request === book.question) return request.reject(error);
        if (HEADER_ERRORS.has(error.errorMessage)) {
            key.introduceAgain();
            return this.repeat(request, error);
        }
        if (error.errorMessage === "AUTH_KEY_PERM_EMPTY" && keys.dropTemporary()) {
            this.repeat(request, error);
            return close("restart");
        }
        if (error.code === 401 && !SIGN_IN_STEPS.has(error.errorMessage)) this.loginRefused(error);
        request.reject(error);
    }

    onUpdate(update: Api.TypeUpdates | Error, msgId: MsgId, now: number) {
        const { state, events, keys, activity, options } = this.parts;
        if (!state.check.acceptUpdate(msgId)) return;
        if (options.purpose === "content") throw new LinkFault("A content server sent an update");
        keys.worked(now);
        activity.use(now);
        if (update instanceof Error) events.unreadable(update);
        else events.update(update);
    }

    private loginRefused(error: RPCError) {
        const { dc, key, keys, login, close, options } = this.parts;
        if (login.isAtHome && !options.isMainSender && keys.dropTemporary()) {
            error.isTemporary = true;
            return close("restart");
        }
        dc.authorized = false;
        key.introduceAgain();
        if (login.isAtHome) return;
        error.isTemporary = true;
        close("restart", login.lost(error.errorMessage));
    }

    private repeat(request: RequestState, error: RPCError) {
        const { book, options } = this.parts;
        if (!book.postpone(request, options.client._bot ? LONGEST_PAUSES_FOR_BOTS_S : LONGEST_PAUSES_S)) request.reject(error);
    }
}
