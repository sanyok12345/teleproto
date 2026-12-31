import { unionId } from "../../../Helpers";
import { toNativeBigInt } from "../../../platform/bigInt";
import type { Api } from "../../../tl";
import { Reader } from "../../../tl/binary/Reader";
import { GZIPPacked, MessageContainer, RPCResult, readBody } from "../../../tl/core";
import type { MsgId } from "../clock/MessageIds";
import { LinkFault } from "../LinkFault";
import type { Acknowledgements } from "../packet/Acknowledgements";
import type { RpcAnswers } from "./RpcAnswers";
import type { ServiceMessages } from "./ServiceMessages";

const UPDATES_ID = unionId("Updates");

export interface UpdateTarget {
    onUpdate(update: Api.TypeUpdates | Error, msgId: MsgId, now: number): void;
}

function isUpdates(body: unknown): body is Api.TypeUpdates {
    return (body as { SUBCLASS_OF_ID?: number } | undefined)?.SUBCLASS_OF_ID === UPDATES_ID;
}

function unpack({ data }: GZIPPacked): unknown {
    try {
        return readBody(new Reader(data), data.length);
    } catch (error) {
        throw new LinkFault(`Damaged gzip_packed: ${error}`, { endsSession: !data.length });
    }
}

export class MessageRouter {
    constructor(
        private readonly acks: Acknowledgements,
        private readonly answers: RpcAnswers,
        private readonly service: ServiceMessages,
        private readonly updates: UpdateTarget
    ) {}

    route(msgId: MsgId, seqNo: number, body: unknown, now: number): void {
        if (seqNo & 1) this.acks.add(msgId, now);
        if (body instanceof MessageContainer) return body.messages.forEach((inner) => this.route(toNativeBigInt(inner.msgId), inner.seqNo, inner.obj, now));
        if (body instanceof GZIPPacked) return this.route(msgId, 0, unpack(body), now);
        if (body instanceof RPCResult) return this.answers.handle(body, msgId, now);
        if (body instanceof Error || isUpdates(body)) return this.updates.onUpdate(body, msgId, now);
        this.service.handle(body, msgId, now);
    }
}
