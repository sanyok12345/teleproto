import { Api } from "../../tl";
import type { RequestState } from "../mtproto/RequestState";

const ORDERED_REQUESTS = new Set([
    "messages.SendMessage",
    "messages.SendMedia",
    "messages.SendMultiMedia",
    "messages.ForwardMessages",
    "messages.SendInlineBotResult",
]);

export class RequestQueue {
    readonly requests: RequestState[] = [];
    readonly service: RequestState[] = [];
    private readonly serviceStates = new WeakSet<RequestState>();
    private readonly lastMessages = new Map<string, RequestState>();
    private wake?: () => void;

    get size() {
        return this.requests.length + this.service.length;
    }

    isService(state: RequestState) {
        return this.serviceStates.has(state);
    }

    push(state: RequestState) {
        if (!state.msgId && ORDERED_REQUESTS.has(state.request.className)) this.chain(state);
        this.requests.push(state);
        this.notify();
    }

    private chain(state: RequestState) {
        const { peer, toPeer = peer } = state.request as any;
        const chat = `${toPeer?.className} ${toPeer?.userId ?? toPeer?.chatId ?? toPeer?.channelId}`;
        const last = this.lastMessages.get(chat);
        if (last && !last.msgId) state.after = last;
        this.lastMessages.set(chat, state);
        void state.finished.promise.then(() => {
            if (this.lastMessages.get(chat) !== state) return;
            if (state.after && !state.after.msgId) this.lastMessages.set(chat, state.after);
            else this.lastMessages.delete(chat);
        });
    }

    pushService(state: RequestState) {
        this.serviceStates.add(state);
        this.service.push(state);
        this.notify();
    }

    requeue(states: RequestState[]) {
        const requests: RequestState[] = [];
        const service: RequestState[] = [];
        for (const state of states) {
            if (state.cancelled) continue;
            state.msgId = undefined;
            state.containerId = undefined;
            (this.isService(state) ? service : requests).push(state);
        }
        this.service.unshift(...service);
        this.requests.unshift(...requests);
        this.notify();
    }

    remove(state: RequestState) {
        const index = this.requests.indexOf(state);
        if (index >= 0) this.requests.splice(index, 1);
    }

    next(includeRequests: boolean): RequestState[] | undefined {
        if (this.service.length) return this.service;
        if (includeRequests && this.requests.length) return this.requests;
        return undefined;
    }

    waitForWork(): Promise<void> {
        return new Promise((resolve) => {
            this.wake = resolve;
        });
    }

    notify() {
        const wake = this.wake;
        this.wake = undefined;
        wake?.();
    }

    rejectAll(error: Error) {
        for (const state of [...this.requests, ...this.service]) {
            if (!(state.request instanceof Api.MsgsAck)) state.reject(error);
        }
        this.requests.length = 0;
        this.service.length = 0;
    }
}
