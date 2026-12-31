import { MediaAbortError, RPCError } from "../../../errors";
import { untilAborted } from "../../../extensions/untilAborted";
import type { SessionSlot } from "../../../network/dc/pool/SessionSlot";
import type { MTProtoSession } from "../../../network/session/MTProtoSession";
import { RequestState } from "../../../network/session/requests/RequestState";
import type { Api } from "../../../tl";

export class PartRequest {
    isCutOff = false;

    constructor(
        private readonly slot: SessionSlot,
        private readonly signal?: AbortSignal
    ) {}

    async ask(build: () => Api.AnyRequest): Promise<unknown> {
        const { slot, signal } = this;
        let session: MTProtoSession | undefined;
        slot.enter();
        try {
            session = await untilAborted(slot.ensureConnected(), signal);
            return await this.answerOf(session, build());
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
        const state = new RequestState(request);
        session.addStateToQueue(state);
        try {
            return await untilAborted(state.promise, signal);
        } catch (error) {
            if (signal?.aborted) session.cancelRequest(state, new MediaAbortError());
            throw error;
        }
    }
}
