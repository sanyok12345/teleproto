import { timers, type Buffer } from "../../../platform";
import { FrameType, writeFrame } from "./frames";
import type { Lane, LaneOwner } from "./Lane";
import { Lanes } from "./Lanes";
import { greetRelay, type RelayTerms } from "./relayGreeting";
import type { RelayOptions } from "./relayOptions";
import type { RelayPauses } from "./RelayPauses";
import { RelayReader } from "./RelayReader";
import { RelayRequests } from "./RelayRequests";
import { relayClosed, type RelaySocket } from "./RelaySocket";
import { RelayWriter } from "./RelayWriter";
import { Streams } from "./Streams";

const WATCH_MS = 1_000;

export class RelaySession implements LaneOwner {
    readonly requests: RelayRequests;
    terms!: RelayTerms;
    ended?: Promise<void>;
    private readonly life = new AbortController();
    private readonly streams = new Streams();
    private readonly lanes = new Lanes(this);
    private readonly writer = new RelayWriter(this.streams, this.lanes);
    private readonly reader: RelayReader;
    private starting?: Promise<void>;
    private watching?: ReturnType<typeof setInterval>;
    private resting?: ReturnType<typeof setTimeout>;

    constructor(
        readonly options: RelayOptions,
        private readonly pauses: RelayPauses,
        private readonly idleMs: number
    ) {
        this.requests = new RelayRequests(options.base, options.requestTimeoutMs);
        this.reader = new RelayReader(this.streams, this.lanes, { credit: () => this.wake(), closed: (stream) => this.drop(stream) });
    }

    get isOver(): boolean {
        return this.life.signal.aborted;
    }

    async open(stream: RelaySocket) {
        const endingLanes = this.lanes.ownIds.filter((id) => !this.streams.get(id));
        if (this.streams.size + endingLanes.length >= this.options.maxStreams) throw new Error("WEB proxy stream limit reached");
        clearTimeout(this.resting);
        this.streams.add(stream);
        await (this.starting ??= this.start());
        this.life.signal.throwIfAborted();
        if (stream.isClosed) throw relayClosed();
        this.lanes.of(stream.id).add(writeFrame(FrameType.Open, stream.id));
        stream.isOpen = true;
    }

    leave(stream: RelaySocket) {
        if (!this.streams.remove(stream)) return;
        if (stream.isOpen) {
            const lane = this.lanes.of(stream.id);
            lane.add(writeFrame(FrameType.Close, stream.id));
            if (this.terms.mode === "websocket-lanes") lane.endWhenSent();
        }
        this.restIfUnused();
    }

    returnWindow(stream: RelaySocket) {
        this.writer.returnWindow(stream);
    }

    wake() {
        this.writer.wake();
    }

    receive(batch: Buffer, lane: Lane) {
        this.writer.answered();
        this.reader.read(batch, lane);
    }

    laneEnded({ id }: Lane) {
        if (!id || this.streams.get(id)) throw new Error("Invalid WEB proxy lane closure");
        this.lanes.close(id);
    }

    laneBroke({ id }: Lane) {
        if (!id) return this.fail(relayClosed());
        this.lanes.close(id);
        const stream = this.streams.get(id);
        if (stream) this.drop(stream);
    }

    fail(error: Error) {
        if (this.isOver) return;
        this.pauses.extend();
        void this.close(error);
    }

    close(reason: Error = relayClosed()): Promise<void> {
        return (this.ended ??= this.end(reason));
    }

    private async start() {
        const { options, requests, pauses, life: { signal } } = this;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await timers.sleep(pauses.leftMs, { signal });
            timer = setTimeout(() => this.fail(new Error("WEB proxy startup timed out")), options.connectTimeoutMs);
            this.terms = await greetRelay(requests, options, signal);
            signal.throwIfAborted();
            this.watching = setInterval(() => this.watch(performance.now()), WATCH_MS);
            (this.watching as { unref?: () => void }).unref?.();
            if (this.terms.mode !== "websocket-lanes") await this.lanes.common.start();
            pauses.reset();
        } catch (error) {
            this.fail(error as Error);
        } finally {
            clearTimeout(timer);
        }
    }

    private watch(now: number) {
        if (this.writer.isLeftUnanswered(now)) this.fail(new Error("WEB proxy relay does not answer"));
        else if (this.lanes.hasStuck(now)) this.fail(new Error("WEB proxy carrier stalled"));
    }

    private drop(stream: RelaySocket) {
        stream.end(relayClosed());
        this.streams.remove(stream);
        if (this.terms.mode === "websocket-lanes") this.lanes.close(stream.id);
        this.restIfUnused();
    }

    private restIfUnused() {
        if (this.streams.size) return;
        if (!this.idleMs) return void this.close();
        this.resting = setTimeout(() => void this.close(), this.idleMs);
        (this.resting as { unref?: () => void }).unref?.();
    }

    private async end(reason: Error) {
        this.life.abort(reason);
        clearInterval(this.watching);
        clearTimeout(this.resting);
        this.writer.stop();
        this.lanes.closeAll();
        for (const stream of this.streams.all()) {
            stream.end(reason);
            this.streams.remove(stream);
        }
        if (this.terms) await this.requests.endSession(this.terms.token);
    }
}
