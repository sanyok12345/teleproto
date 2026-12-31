import { RPCMessageToError, type RPCError } from "../../../errors";
import { Buffer } from "../../../platform";
import { toNativeBigInt } from "../../../platform/bigInt";
import type { Api } from "../../../tl";
import { Reader } from "../../../tl/binary/Reader";
import type { RPCResult } from "../../../tl/core";
import type { MsgId } from "../clock/MessageIds";
import type { ServerClock } from "../clock/ServerClock";
import { LinkFault } from "../LinkFault";
import type { Acknowledgements } from "../packet/Acknowledgements";

const LARGE_ANSWER_BYTES = 16 * 1024;
const MAX_UNWANTED_BYTES = 256 * 1024;

export interface OpenRequest {
    readonly request: unknown;
    resolve(value: unknown): void;
    reject(error: unknown): void;
}

export interface AnswerTarget<Request extends OpenRequest = OpenRequest> {
    takeAnswered(msgId: MsgId): Request | undefined;
    wasCancelled(msgId: MsgId): boolean;
    onSuccess(value: unknown, now: number): void;
    onError(request: Request, error: RPCError): void;
}

export class RpcAnswers<Request extends OpenRequest = OpenRequest> {
    private unwantedBytes = 0;

    constructor(
        private readonly target: AnswerTarget<Request>,
        private readonly acks: Acknowledgements,
        private readonly clock: ServerClock
    ) {}

    handle(answer: RPCResult, msgId: MsgId, now: number) {
        if (answer.reqMsgId.isZero()) throw new LinkFault("rpc_result answers no request");
        const questionId = toNativeBigInt(answer.reqMsgId);
        this.clock.compare(msgId, questionId, now);
        const open = this.target.takeAnswered(questionId);
        if (!open) this.ignore(answer, this.target.wasCancelled(questionId), now);
        else if (answer.error) this.target.onError(open, RPCMessageToError(answer.error, open.request as Api.AnyRequest));
        else this.succeed(open, answer.body ?? Buffer.alloc(0), now);
    }

    private succeed(open: Request, body: Buffer, now: number) {
        let value: unknown;
        try {
            value = (open.request as { readResult(reader: Reader): unknown }).readResult(new Reader(body));
            open.resolve(value);
        } catch (error) {
            open.reject(error);
        }
        this.target.onSuccess(value, now);
    }

    private ignore({ error, size }: RPCResult, isExpected: boolean, now: number) {
        if (error) return this.acks.hurry(now);
        if (isExpected || size <= LARGE_ANSWER_BYTES) return;
        this.unwantedBytes += size;
        if (this.unwantedBytes > MAX_UNWANTED_BYTES) throw new LinkFault("Too many answers nobody waits for", { sparesAddress: true });
    }
}
