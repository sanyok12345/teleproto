import type { TelegramClient } from "../TelegramClient";
import type { UpdateConnectionState } from "../../network";
import type { EventBuilder } from "../../events/common";
import { timers } from "../../platform";
import { Api } from "../../tl";
import { StopPropagation } from "./StopPropagation";
import { UpdateLanes } from "./UpdateLanes";
import { FirstHandlerWait } from "./FirstHandlerWait";
import { buildEvent } from "./buildEvent";
import { peerIdOf } from "./updateKinds";
import { reportHandlerError } from "./reportHandlerError";

const SELF_WAIT_MS = 5000;

type DispatchedUpdate = UpdateConnectionState | any;

export class UpdateDispatcher {
    private readonly lanes = new UpdateLanes();
    private readonly preparing = new Map<object, Promise<unknown>>();
    private readonly firstHandler = new FirstHandlerWait();

    constructor(private readonly client: TelegramClient) {}

    dispatch(update: DispatchedUpdate): Promise<void> {
        const { client } = this;
        if (client._destroyed || this.firstHandler.keep(update)) return Promise.resolve();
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
        try {
            await Promise.race([this.client.getMe(true), timers.sleep(SELF_WAIT_MS, { ref: false })]);
        } catch {}
    }

    private inTurn(target: object, isReady: boolean, prepare: () => Promise<unknown>): Promise<unknown> | undefined {
        const { preparing } = this;
        const turn = isReady ? preparing.get(target)?.then(() => {}, () => {}) : prepare();
        if (!turn) return undefined;
        preparing.set(target, turn);
        const leave = () => {
            if (preparing.get(target) === turn) preparing.delete(target);
        };
        turn.then(leave, leave);
        return turn;
    }

    private async runEventBuilders(update: DispatchedUpdate): Promise<void> {
        const { client, preparing } = this;
        const self = this.inTurn(client, !!client._selfInputPeer, () => preparing.get(client) ?? this.readSelf());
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
            const resolved = this.inTurn(builder, builder.resolved, () => builder.resolve(client));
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
