import { findServerKey, type FindServerKey } from "../../../crypto/RSA";
import { InvalidBufferError, SecurityError } from "../../../errors";
import type { Logger } from "../../../extensions/Logger";
import { untilAborted } from "../../../extensions/untilAborted";
import { withTimeout } from "../../../extensions/withTimeout";
import { EXCHANGE_WITHIN_MS, exchangeKey, type AuthKeyExchangeResult, type AuthKeyParams, type Question } from "./exchangeSteps";
import type { PlainSender } from "./PlainSender";

interface OpenExchange {
    readonly steps: ReturnType<typeof exchangeKey>;
    readonly question: Question;
}

class LateAnswerError extends SecurityError {}

function isBrokenOff(error: unknown): boolean {
    const isRefused = error instanceof InvalidBufferError && error.code === 404;
    return !isRefused && !(error instanceof SecurityError);
}

export class KeyExchange {
    private interrupted?: OpenExchange;
    private patience = 1;

    constructor(
        private readonly log: Logger,
        private readonly params?: AuthKeyParams,
        private readonly findKey: FindServerKey = findServerKey
    ) {}

    async run(sender: PlainSender, signal?: AbortSignal): Promise<AuthKeyExchangeResult> {
        const startedAt = performance.now();
        const { steps, question: first } = this.interrupted ?? (await this.begin());
        this.interrupted = undefined;
        for (let question = first; ; ) {
            const answer = await this.ask({ steps, question }, sender, startedAt, signal);
            const step = await untilAborted(steps.next(answer), signal);
            signal?.throwIfAborted();
            if (step.done) return step.value;
            question = step.value;
        }
    }

    private async begin(): Promise<OpenExchange> {
        this.log.debug("Starting a key exchange");
        const steps = exchangeKey(this.findKey, this.params);
        const { value } = await steps.next();
        return { steps, question: value as Question };
    }

    private async ask(exchange: OpenExchange, sender: PlainSender, startedAt: number, signal?: AbortSignal): Promise<unknown> {
        const { request, answerWithinMs } = exchange.question;
        const limitMs = EXCHANGE_WITHIN_MS * this.patience;
        const elapsedMs = () => performance.now() - startedAt;
        const tooLate = `${request.className} got no answer within ${limitMs / 1000}s`;
        try {
            const answer = await withTimeout(sender.send(request), limitMs - elapsedMs(), tooLate, signal);
            if (elapsedMs() >= answerWithinMs * this.patience) throw new LateAnswerError(`The answer to ${request.className} came too late`);
            return answer;
        } catch (error) {
            if (error instanceof LateAnswerError) this.patience = 2;
            if (isBrokenOff(error)) this.interrupted = exchange;
            throw error;
        }
    }
}
