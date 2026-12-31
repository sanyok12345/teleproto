import type { TelegramClient } from "../../TelegramClient";
import type { UpdateConnectionState } from "../../../network";
import type { EventBuilder } from "../../../events/common";
import { withTimeout } from "../../../extensions/withTimeout";
import { Api } from "../../../tl";
import { StopPropagation } from "./StopPropagation";
import { UpdateLanes } from "./UpdateLanes";
import { FirstHandlerWait } from "./FirstHandlerWait";
import { ReadyGate } from "./ReadyGate";
import { buildEvent } from "./buildEvent";
import { peerIdOf } from "./peerIdOf";
import { reportHandlerError } from "./reportHandlerError";

const SELF_WAIT_MS = 5000;

type DispatchedUpdate = UpdateConnectionState | any;

export class UpdateDispatcher {
    private readonly lanes = new UpdateLanes();
    private readonly firstHandler = new FirstHandlerWait();
    private readonly gates = new WeakMap<EventBuilder, ReadyGate>();
    private selfTurn?: Promise<void>;

    constructor(private readonly client: TelegramClient) {}

    dispatch(update: DispatchedUpdate): Promise<void> {
        const { client } = this;
        if (client._destroyed || this.firstHandler.keep(update, client._isStarting)) return Promise.resolve();
        const mode = client._sequentialUpdates;
        if (!mode) return this.deliver(update);
        return this.lanes.add(mode === "chat" ? laneOf(update) : "", () => this.deliver(update));
    }

    handlerAdded(): void {
        const kept = this.firstHandler.end();
        if (!kept.length) return;
        queueMicrotask(() => {
            for (const update of kept) {
                this.dispatch(update).catch((e) => this.client._log.error(`Error dispatching update: ${e}`));
            }
        });
    }

    clear(): void {
        this.firstHandler.end();
        this.lanes.clear();
    }

    private async deliver(update: DispatchedUpdate): Promise<void> {
        const { client } = this;
        if (!update || client._destroyed) return;
        if (update instanceof Api.UpdateNewScheduledMessage) (update.message as Api.Message)._scheduled = true;
        if (client._eventBuilders.length) await this.runEventBuilders(update);
        if (!client._destroyed) await client.updates._dispatch(update);
    }

    private async readSelf(): Promise<void> {
        await withTimeout(this.client.getMe(true), SELF_WAIT_MS, "The own account is not known yet").catch(() => {});
    }

    private waitForSelf(): Promise<void> | undefined {
        const { client, selfTurn } = this;
        const turn = client._selfInputPeer ? selfTurn?.then(() => {}) : selfTurn ?? this.readSelf();
        if (!turn) return undefined;
        this.selfTurn = turn;
        void turn.then(() => {
            if (this.selfTurn === turn) this.selfTurn = undefined;
        });
        return turn;
    }

    private gateOf(builder: EventBuilder): ReadyGate {
        let gate = this.gates.get(builder);
        if (!gate) this.gates.set(builder, (gate = new ReadyGate(() => builder.resolved, async () => builder.resolve(this.client))));
        return gate;
    }

    private async runEventBuilders(update: DispatchedUpdate): Promise<void> {
        const { client } = this;
        const self = this.waitForSelf();
        if (self) await self;
        for (const [builder, callback] of [...client._eventBuilders]) {
            if (client._destroyed) return;
            if (!builder || !callback) continue;
            const event = await this.eventFor(builder, update, callback);
            if (!event) continue;
            try {
                await callback(event);
            } catch (e) {
                if (e instanceof StopPropagation) break;
                await reportHandlerError(client, e);
            }
        }
    }

    private async eventFor(builder: EventBuilder, update: DispatchedUpdate, callback: CallableFunction): Promise<any> {
        const { client } = this;
        let step = "resolving event builder";
        try {
            const resolved = this.gateOf(builder).pass(update);
            if (resolved) await resolved;
            step = "building event";
            const event = buildEvent(client, builder, update, callback);
            step = "in event filter";
            return event && (await builder.filter(event)) ? event : undefined;
        } catch (error) {
            client._log.error(`Error ${step}: ${error}`);
            return undefined;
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
