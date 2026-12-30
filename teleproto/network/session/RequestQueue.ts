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
    private readonly messages = new WeakSet<RequestState>();
    private wake?: () => void;

    get size() {
        return this.requests.length + this.service.length;
    }

    isService(state: RequestState) {
        return this.serviceStates.has(state);
    }

    push(state: RequestState) {
        if (!state.msgId && ORDERED_REQUESTS.has(state.request.className)) {
            this.messages.add(state);
            const previous = this.lastMessage();
            if (previous) state.waitFor(previous);
        }
        this.requests.push(state);
        this.notify();
    }

    private lastMessage(): RequestState | undefined {
        for (let i = this.requests.length - 1; i >= 0; i--) {
            if (this.messages.has(this.requests[i])) return this.requests[i];
        }
        return undefined;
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
        prepend(this.service, service);
        prepend(this.requests, requests);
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

function prepend(queue: RequestState[], states: RequestState[]) {
    const later = queue.splice(0);
    for (const state of states) queue.push(state);
    for (const state of later) queue.push(state);
}
