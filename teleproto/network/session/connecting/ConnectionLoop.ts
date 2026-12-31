import Deferred from "../../../extensions/Deferred";
import type { Logger } from "../../../extensions/Logger";
import { untilAborted } from "../../../extensions/untilAborted";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { LAYER } from "../../../tl/runtime/Registry";
import { LinkFault } from "../../mtproto/LinkFault";
import { KeyMaker } from "../keys/KeyMaker";
import { BindingRefusedError, KeyOpening } from "../keys/KeyOpening";
import type { Packing } from "../link/LinkWriter";
import { whyClosed, type LinkClose } from "../link/LinkClose";
import { SessionLink } from "../link/SessionLink";
import type { SessionParts } from "../SessionParts";
import { SessionStopped } from "../SessionStopped";
import { Dialer } from "./Dialer";
import { GiveUp } from "./GiveUp";
import type { OpenConnection, Route } from "./Route";

const CONNECT_TIMEOUT_S = 10;
const COMPRESS_FROM = 128;
const COMPRESS_FROM_FOR_BOTS = 1024;
const NO_QUERY = { getBytes: () => Buffer.alloc(0) } as Api.AnyRequest;

export class ConnectionLoop {
    readonly ready = new Deferred<void>();
    link?: SessionLink;
    private readonly log: Logger;
    private readonly life = new AbortController();
    private readonly giveUp: GiveUp;
    private readonly dialer: Dialer;
    private readonly maker: KeyMaker;
    private readonly opening: KeyOpening;
    private wasConnected = false;

    constructor(
        private readonly parts: SessionParts,
        route: Route,
        private readonly onEnd: (end: SessionStopped) => void
    ) {
        const { options, limits, activity } = parts;
        const { signal } = this.life;
        const timeoutMs = (options.connectTimeout || CONNECT_TIMEOUT_S) * 1000;
        this.log = options.logger;
        this.giveUp = new GiveUp(options);
        this.dialer = new Dialer({ route, limits, timeoutMs, signal, isNeeded: () => activity.isNeeded(performance.now()) });
        this.maker = new KeyMaker(parts, this.dialer, signal, () => this.restart());
        this.opening = new KeyOpening(parts);
    }

    async run() {
        try {
            for (;;) this.still(await this.serve().catch((error) => this.attemptFailed(error)));
        } catch (error) {
            if (this.life.signal.aborted) return;
            this.onEnd(error instanceof SessionStopped ? error : new SessionStopped(error as Error, "disconnected", true));
        }
    }

    wake() {
        if (this.link) this.link.wake();
        else this.dialer.work();
    }

    restart() {
        this.link?.close("restart");
    }

    end(reason: Error): Promise<void> {
        this.life.abort(reason);
        this.ready.reject(reason);
        this.link?.close("restart");
        return this.dialer.close();
    }

    private async serve() {
        const { dialer, maker, giveUp } = this;
        this.parts.events.connecting(this.wasConnected ? "reconnecting" : "connecting");
        this.still(await maker.makeMissing(giveUp.isLastAttempt));
        const open = this.still(await dialer.dial(giveUp.isLastAttempt));
        try {
            await this.follow(open);
        } finally {
            this.link?.close("restart");
            this.link = undefined;
            void dialer.drop(open);
        }
    }

    private async follow(open: OpenConnection) {
        const { dialer, opening, giveUp } = this;
        const link = (this.link = this.linkOver(open));
        opening.ask();
        link.start();
        const isOpen = this.still(await opening.finish(link));
        if (isOpen) this.connected(link);
        const close = this.still(await link.closed);
        this.link = undefined;
        this.log.info(`Connection to dc ${this.parts.dc.dcId} via ${open.connection} closed (${whyClosed(close)})`);
        if (link.hasAnswered) giveUp.answered();
        if (isAddressToBlame(close)) dialer.blame(open, close.error);
        this.still(await untilAborted(this.settle(close, isOpen), this.life.signal));
        if (close.reason === "restart") return;
        if (!isOpen) throw close.error ?? new Error(`Connection to dc ${this.parts.dc.dcId} closed (${close.reason})`);
        if (close.reason !== "fault") giveUp.connectionLost();
    }

    private still<T>(value: T): T {
        this.life.signal.throwIfAborted();
        return value;
    }

    private linkOver(open: OpenConnection): SessionLink {
        const isAfterFailure = this.giveUp.hasFailed;
        return new SessionLink(open, this.parts, { isAfterFailure, packing: this.packing(), lookAfter: (now) => this.lookAfter(now) });
    }

    private packing(): Packing {
        const { client, dcId } = this.parts.options;
        const compressFrom = client._bot ? COMPRESS_FROM_FOR_BOTS : COMPRESS_FROM;
        const introduction = () => client._buildInitConnection(NO_QUERY, dcId) as Api.AnyRequest;
        return { compressFrom, header: () => new Api.InvokeWithLayer({ layer: LAYER, query: introduction() }).getBytes() };
    }

    private connected(link: SessionLink) {
        const { events } = this.parts;
        this.giveUp.connected();
        events.connected();
        if (this.wasConnected) void link.answered.promise.then(() => events.returned());
        this.wasConnected = true;
        this.ready.resolve();
    }

    private async settle({ reason, error }: LinkClose, wasOpen: boolean) {
        const { state, keys, login, book, events } = this.parts;
        if (reason === "flood") book.connectionFlooded();
        book.connectionLost();
        if (wasOpen) events.disconnected();
        if (error instanceof LinkFault && error.endsSession) {
            state.reset();
            book.startOver();
        }
        if (error instanceof SessionStopped) throw error;
        if (reason === "bad-key") await login.keyRefused(keys.refused());
        if (error instanceof BindingRefusedError && error.isAboutKey) await login.keyRefused(keys.bindingRefused(performance.now()));
    }

    private async attemptFailed(reason: unknown) {
        const { signal } = this.life;
        signal.throwIfAborted();
        if (reason instanceof SessionStopped) throw reason;
        const error = reason instanceof Error ? reason : new Error(String(reason));
        const isFirst = !this.giveUp.hasFailed;
        this.giveUp.attemptFailed(error);
        this.log.warn(`Connection to dc ${this.parts.dc.dcId} failed: ${error.message}`);
        if (!this.wasConnected) await untilAborted(this.parts.events.attemptFailed(error, isFirst), signal);
        this.restIfUnused(performance.now());
        signal.throwIfAborted();
    }

    private lookAfter(now: number): number {
        this.maker.renewAgeing(now);
        return this.restIfUnused(now);
    }

    private restIfUnused(now: number): number {
        const { options, activity, dc } = this.parts;
        const rest = options.rest?.();
        if (!rest) return Infinity;
        const restsAt = activity.restsAt(rest.afterMs);
        if (now >= restsAt) this.onEnd(new SessionStopped(new Error(`Session for dc ${dc.dcId} was idle`)));
        return rest.isExact ? restsAt : Infinity;
    }
}

function isAddressToBlame({ reason, error }: LinkClose): boolean {
    return reason !== "restart" && !(error instanceof LinkFault && error.sparesAddress);
}
