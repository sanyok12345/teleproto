import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { MessageContainer, TLMessage } from "../../../tl/core";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { OutgoingObject, RequestState } from "./RequestState";

const VECTOR = 0x1cb5c415;
const SERVICE_REQUESTS = new Set(["Ping", "PingDelayDisconnect", "GetFutureSalts", "RpcDropAnswer", "DestroySession", "DestroyAuthKey"]);

export function expectsAnswer(request: OutgoingObject): request is Api.AnyRequest {
    return request.classType === "request";
}

export function isContentRelated(request: OutgoingObject): boolean {
    return expectsAnswer(request) && !SERVICE_REQUESTS.has(request.className);
}

export function invokeAfter(msgIds: readonly MsgId[]): Buffer {
    const isSingle = msgIds.length === 1;
    const headSize = isSingle ? 4 : 12;
    const link = Buffer.allocUnsafe(headSize + 8 * msgIds.length);
    link.writeUInt32LE(isSingle ? Api.InvokeAfterMsg.CONSTRUCTOR_ID : Api.InvokeAfterMsgs.CONSTRUCTOR_ID, 0);
    if (!isSingle) {
        link.writeUInt32LE(VECTOR, 4);
        link.writeInt32LE(msgIds.length, 8);
    }
    msgIds.forEach((msgId, index) => link.writeBigInt64LE(msgId, headSize + 8 * index));
    return link;
}

export function requestParts({ request, data }: RequestState, body: Buffer, after: readonly MsgId[], introduction?: () => Buffer): Buffer[] {
    const size = data.length + TLMessage.SIZE_OVERHEAD;
    if (size > MessageContainer.MAXIMUM_SIZE) throw new Error(`${request.className} payload of ${data.length} bytes is too big`);
    const parts = after.length ? [invokeAfter(after), body] : [body];
    const isIntroduced = !introduction || !isContentRelated(request) || request instanceof Api.InvokeWithLayer;
    return isIntroduced ? parts : [introduction(), ...parts];
}
