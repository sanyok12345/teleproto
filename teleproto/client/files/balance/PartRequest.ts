import { MediaAbortError, RPCError } from "../../../errors";
import { untilAborted } from "../../../extensions/untilAborted";
import type { SessionSlot } from "../../../network/dc/pool/SessionSlot";
import type { MTProtoSession } from "../../../network/session/MTProtoSession";
import { RequestState } from "../../../network/session/requests/RequestState";
import type { Api } from "../../../tl";

type InTurn = <T>(send: () => Promise<T>) => Promise<T>;

export class PartRequest {
    isCutOff = false;
    tookMs = 0;

    constructor(
        private readonly slot: SessionSlot,
        private readonly signal?: AbortSignal
    ) {}

    async ask(build: () => Api.AnyRequest, inTurn: InTurn): Promise<unknown> {
        const { slot, signal } = this;
        let session: MTProtoSession | undefined;
        slot.enter();
        try {
            const connected = (session = await untilAborted(slot.ensureConnected(), signal));
            return await inTurn(() => this.answerOf(connected, build()));
        } catch (error) {
            const isEnded = slot.state === "dead" || !!session?.userDisconnected;
            this.isCutOff = isEnded && !(error instanceof RPCError);
            throw error;
        } finally {
            slot.leave();
        }
    }

    private async answerOf(session: MTProtoSession, request: Api.AnyRequest): Promise<unknown> {
        const { signal } = this;
        if (signal?.aborted) throw new MediaAbortError();
        const state = new RequestState(request);
        const sentAt = performance.now();
        session.addStateToQueue(state);
        try {
            const answer = await untilAborted(state.promise, signal);
            this.tookMs = performance.now() - sentAt;
            return answer;
        } catch (error) {
            if (signal?.aborted) session.cancelRequest(state, new MediaAbortError());
            throw error;
        }
    }
}
