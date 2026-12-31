import { Semaphore } from "../../../extensions/Semaphore";
import { untilAborted } from "../../../extensions/untilAborted";
import type { Connection } from "../../connection/Connection";
import { serverDcId } from "../../connection/serverDcId";
import { tempKeyLifetime } from "../../mtproto/keyExchange/bindTemporaryKey";
import { KeyExchange } from "../../mtproto/keyExchange/KeyExchange";
import { PlainSender } from "../../mtproto/keyExchange/PlainSender";
import type { Dialer } from "../connecting/Dialer";
import type { SessionParts } from "../SessionParts";
import type { KeyKind } from "./SessionKeys";

const MAX_AT_ONCE = 200;

const places = new Semaphore(MAX_AT_ONCE);

export class KeyMaker {
    private readonly exchanges: Partial<Record<KeyKind, KeyExchange>> = {};
    private renewal?: Promise<void>;

    constructor(
        private readonly parts: Pick<SessionParts, "options" | "dc" | "keys" | "events">,
        private readonly dialer: Dialer,
        private readonly signal: AbortSignal,
        private readonly onRenewed: () => void
    ) {}

    async makeMissing(isLast: boolean) {
        const { dc, keys } = this.parts;
        if (dc.authKey.getKey()) await dc.authKey.waitForKey();
        for (let kind = keys.missing(performance.now()); kind; kind = keys.missing(performance.now())) {
            if (kind === "temporary" && this.renewal) await this.renewal;
            else await this.make(kind, isLast);
        }
    }

    renewAgeing(now: number) {
        const { keys, options } = this.parts;
        if (this.renewal || !keys.isAgeing(now)) return;
        this.renewal = this.make("temporary", false)
            .then(this.onRenewed)
            .catch((error) => options.logger.debug(`A temporary key for dc ${options.dcId} was not renewed: ${error}`))
            .finally(() => (this.renewal = undefined));
    }

    private async make(kind: KeyKind, isLast: boolean) {
        const { parts: { options, dc, keys, events }, dialer, signal } = this;
        const open = await dialer.dial(isLast);
        const exchange = (this.exchanges[kind] ??= this.exchangeFor(kind, open.connection));
        try {
            const made = await places.run(() => exchange.run(new PlainSender(open.connection, options.logger), signal), signal);
            this.exchanges[kind] = undefined;
            await keys.adopt(kind, made, performance.now());
        } catch (error) {
            dialer.blame(open, error);
            void dialer.drop(open);
            throw error;
        }
        dialer.keep(open);
        if (kind === "permanent") await untilAborted(events.keyChanged(dc.authKey), signal);
    }

    private exchangeFor(kind: KeyKind, { testServers }: Connection): KeyExchange {
        const { options: { dcId, purpose, logger }, dc: { findServerKey } } = this.parts;
        const isTemporary = kind === "temporary";
        const dc = serverDcId(dcId, testServers, isTemporary && purpose === "download");
        const expiresIn = isTemporary || purpose === "content" ? tempKeyLifetime() : undefined;
        return new KeyExchange(logger, { dc, expiresIn }, findServerKey);
    }
}
