import type { AuthKey } from "../../crypto/AuthKey";
import type { Logger } from "../../extensions/Logger";
import { timers } from "../../platform";
import type { Api } from "../../tl";
import type { Connection } from "../connection/Connection";
import { ServerClock } from "../mtproto/clock/ServerClock";
import { AttemptLimits } from "./connecting/AttemptLimits";
import { ConnectionLoop } from "./connecting/ConnectionLoop";
import { fixedRoute, type Route } from "./connecting/Route";
import type { DataCenter } from "./DataCenter";
import { RefusedLogin } from "./keys/RefusedLogin";
import { SessionKeys } from "./keys/SessionKeys";
import { Activity } from "./link/Activity";
import { RequestBook } from "./requests/RequestBook";
import { RequestState } from "./requests/RequestState";
import { SessionEvents } from "./SessionEvents";
import type { SenderLifecycle, SessionOptions } from "./SessionOptions";
import type { SessionParts } from "./SessionParts";
import { SessionState } from "./SessionState";
import type { SessionStopped } from "./SessionStopped";

const CANCELLED = "Connection attempt cancelled";

/** A session with a data center. It takes requests, keeps a connection as long as it runs and gives the answers. */
export class MTProtoSession {
    readonly log: Logger;
    readonly isMain: boolean;
    dcId: number;
    protected readonly parts: SessionParts;
    private loop?: ConnectionLoop;

    constructor(dc: DataCenter, options: SessionOptions) {
        const { logger, isMainSender, dcId, client, purpose, clock = new ServerClock(), limits = new AttemptLimits(), securityChecks } = options;
        const isPrimary = isMainSender || purpose === "requests";
        const state = new SessionState(clock, securityChecks);
        const events = new SessionEvents(options);
        const book = new RequestBook(() => this.wake());
        const keys = new SessionKeys(dc, state, options);
        const login = new RefusedLogin(dc, keys, book, events, options);
        const activity = new Activity(book, isPrimary, () => !!client._isOnline?.() && !timers.isHidden());
        this.parts = { options, dc, state, events, book, keys, login, activity, limits };
        this.log = logger;
        this.isMain = isMainSender;
        this.dcId = dcId;
    }

    async connect(to: Connection | Route, force = false): Promise<boolean> {
        const isRunning = !!this.loop && !this.parts.login.isSuspended;
        if (isRunning && !force && this.isConnected()) return false;
        const loop = isRunning && !force ? this.loop! : this.begin(to);
        await loop.ready.promise;
        return true;
    }

    async disconnect(reason: Error = new Error(`Disconnected from dc ${this.dcId}`)): Promise<void> {
        await this.finish(reason);
    }

    /** Replaces the connection. The session and its requests go on. */
    reconnect() {
        this.loop?.restart();
    }

    /** Starts anew over another connection, and takes the open requests along. */
    restartSession() {
        const { state, book } = this.parts;
        state.reset();
        book.startOver();
        this.reconnect();
    }

    /** Looks at once at what has changed outside, for example whether the account is online. */
    wake() {
        this.loop?.wake();
    }

    send<R extends Api.AnyRequest>(request: R): Promise<R["__response"]> {
        const state = new RequestState<R["__response"]>(request);
        this.addStateToQueue(state as RequestState);
        return state.promise;
    }

    addStateToQueue(state: RequestState) {
        const { login, book, activity } = this.parts;
        if (state.cancelled) return;
        if (this.userDisconnected) return state.reject(new Error(`Cannot send ${state.request.className}: sender for dc ${this.dcId} is disconnected`));
        if (!login.admit(state)) return state.reject(login.refusalOf(state));
        const now = performance.now();
        activity.use(now);
        book.add(state, now);
        this.wake();
    }

    cancelRequest(state: RequestState, reason: unknown) {
        this.parts.book.cancel(state, reason);
        this.wake();
    }

    get authKey(): AuthKey {
        return this.parts.dc.authKey;
    }

    get lifecycle(): SenderLifecycle {
        return this.parts.events.status;
    }

    get userDisconnected(): boolean {
        return this.lifecycle === "dead";
    }

    get connection(): Connection | undefined {
        return this.loop?.link?.open.connection;
    }

    isConnected(): boolean {
        return this.lifecycle === "connected";
    }

    private begin(to: Connection | Route): ConnectionLoop {
        const { state, keys, login, book, activity, options } = this.parts;
        if (this.loop) void this.loop.end(new Error(CANCELLED));
        else state.reset();
        book.connectionLost();
        keys.startOver();
        login.accepted();
        activity.begin(performance.now());
        const route = "next" in to ? to : fixedRoute(to, options.nextConnection);
        const loop = new ConnectionLoop(this.parts, route, (end) => this.loop === loop && void this.finish(end.cause, end));
        this.loop = loop;
        void loop.run();
        return loop;
    }

    private finish(reason: Error, end?: SessionStopped): Promise<void> | undefined {
        const { book, events } = this.parts;
        const { loop } = this;
        this.loop = undefined;
        const closed = loop?.end(end ? reason : new Error(CANCELLED));
        book.ask(undefined);
        book.failAll(() => reason);
        events.ended(end);
        return closed;
    }
}
