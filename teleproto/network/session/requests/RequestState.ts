import type { Buffer } from "../../../platform";
import type { Api } from "../../../tl";
import { GZIPPacked } from "../../../tl/core";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { Envelope } from "../../mtproto/packet/PacketBuilder";

export type OutgoingObject = Api.AnyRequest | Api.MsgsAck | Api.MsgsStateReq | Api.MsgsStateInfo | Api.MsgResendReq;

export type Fate = "sent" | "received" | "unknown";

export interface Sending {
    readonly msgId: MsgId;
    readonly envelope: Envelope;
    readonly at: number;
    fate: Fate;
}

export class RequestState<T = unknown> {
    request: OutgoingObject;
    data: Buffer;
    follows: RequestState[] = [];
    sending?: Sending;
    waitsSince = 0;
    rejections = 0;
    pausedS = 0;
    cancelled = false;
    promise!: Promise<T>;
    resolve!: (value: T) => void;
    reject!: (reason: unknown) => void;
    private outcome?: "answered" | "failed";
    private packed?: { readonly from: Buffer; readonly body: Buffer };

    constructor(request: OutgoingObject) {
        this.request = request;
        this.data = request.getBytes();
        this.open();
    }

    get isSettled(): boolean {
        return this.outcome !== undefined;
    }

    get isDone(): boolean {
        return this.cancelled || this.outcome === "answered";
    }

    body(_msgId: MsgId, compressFrom: number): Buffer {
        const { data } = this;
        if (this.packed?.from !== data) this.packed = { from: data, body: GZIPPacked.gzipIfSmaller(true, data, compressFrom) };
        return this.packed.body;
    }

    resetPromise() {
        if (this.isSettled) this.open();
    }

    private open() {
        this.outcome = undefined;
        this.promise = new Promise<T>((resolve, reject) => {
            this.resolve = (value) => {
                this.outcome ??= "answered";
                this.follows = [];
                resolve(value);
            };
            this.reject = (reason) => {
                this.outcome ??= "failed";
                reject(reason);
            };
        });
        this.promise.catch(() => {});
    }
}
