import type { TelegramClient } from "../TelegramClient";
import type { UpdateConnectionState } from "../../network";
import { returnBigInt } from "../../Helpers";
import { timers } from "../../platform";
import { Api } from "../../tl";
import { StopPropagation } from "./StopPropagation";
import { peerIdOf } from "./updateKinds";
import { reportHandlerError } from "./reportHandlerError";

const SELF_WAIT_MS = 5000;

type DispatchedUpdate = UpdateConnectionState | any;

interface DispatchJob {
    update: DispatchedUpdate;
    resolve: () => void;
    reject: (error: unknown) => void;
    next?: DispatchJob;
}

interface Lane {
    head?: DispatchJob;
    tail?: DispatchJob;
}

export class UpdateDispatcher {
    private readonly lanes = new Map<string, Lane>();
    private self?: Promise<unknown>;

    constructor(private readonly client: TelegramClient) {}

    dispatch(update: DispatchedUpdate): Promise<void> {
        if (this.client._destroyed) return Promise.resolve();
        const mode = this.client._sequentialUpdates;
        if (!mode) return this.deliver(update);
        const key = mode === "chat" ? laneOf(update) : "";
        return new Promise<void>((resolve, reject) => {
            const job: DispatchJob = { update, resolve, reject };
            const lane = this.lanes.get(key);
            if (lane) {
                if (lane.tail) lane.tail.next = job;
                else lane.head = job;
                lane.tail = job;
                return;
            }
            this.lanes.set(key, { head: job, tail: job });
            void this.drain(key);
        });
    }

    clear(): void {
        for (const lane of this.lanes.values()) {
            while (lane.head) {
                const job = lane.head;
                lane.head = job.next;
                job.next = undefined;
                job.resolve();
            }
            lane.tail = undefined;
        }
    }

    private async drain(key: string): Promise<void> {
        const lane = this.lanes.get(key);
        if (!lane) return;
        try {
            while (lane.head) {
                const job = lane.head;
                lane.head = job.next;
                job.next = undefined;
                if (!lane.head) lane.tail = undefined;
                try {
                    if (!this.client._destroyed) await this.deliver(job.update);
                    job.resolve();
                } catch (error) {
                    job.reject(error);
                }
            }
        } finally {
            if (this.lanes.get(key) === lane) this.lanes.delete(key);
        }
    }

    private async deliver(update: DispatchedUpdate): Promise<void> {
        const client = this.client;
        if (!update) return;
        if (update instanceof Api.UpdateNewScheduledMessage) (update.message as Api.Message)._scheduled = true;
        if (client._eventBuilders.length) await this.runEventBuilders(update);
        if (!client._destroyed) await client.updates._dispatch(update);
    }

    private async readSelf(): Promise<void> {
        try {
            await this.client.getMe(true);
        } catch {}
    }

    private async runEventBuilders(update: DispatchedUpdate): Promise<void> {
        const client = this.client;
        if (!client._selfInputPeer) {
            this.self ??= Promise.race([this.readSelf(), timers.sleep(SELF_WAIT_MS, { ref: false })]).finally(() => (this.self = undefined));
            await this.self;
        }
        for (const [builder, callback] of [...client._eventBuilders]) {
            if (client._destroyed) return;
            if (!builder || !callback) continue;
            try {
                if (!builder.resolved) await builder.resolve(client);
            } catch (e) {
                client._log.error(`Error resolving event builder: ${e}`);
                continue;
            }
            let event;
            builder.client = client;
            try {
                event = builder.build(
                    update,
                    callback,
                    client._selfInputPeer ? returnBigInt(client._selfInputPeer.userId) : undefined
                );
            } catch (e) {
                client._log.error(`Error building event: ${e}`);
                continue;
            }
            if (!event) continue;
            event._client = client;
            if ("_eventName" in event) {
                event.originalUpdate = update;
                event._entities = update._entities ?? new Map();
                event._setClient(client);
            }
            let accepted;
            try {
                accepted = await builder.filter(event);
            } catch (e) {
                client._log.error(`Error in event filter: ${e}`);
                continue;
            }
            if (!accepted) continue;
            try {
                await callback(event);
            } catch (e) {
                if (e instanceof StopPropagation) break;
                await reportHandlerError(client, e);
            }
        }
    }
}

function laneOf(update: DispatchedUpdate): string {
    try {
        return peerIdOf(update) ?? "";
    } catch {
        return "";
    }
}
