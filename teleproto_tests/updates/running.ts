import bigInt from "big-integer";
import { vi } from "vitest";
import { TelegramClient } from "../../teleproto";
import { UpdateGap } from "../../teleproto/client/updates/state/UpdateGap";
import { UpdateManager } from "../../teleproto/client/updates/UpdateManager";
import { MemorySession } from "../../teleproto/sessions";
import type { StoredUpdateState } from "../../teleproto/sessions/Session";
import { Api } from "../../teleproto/tl";
import { serverState } from "./objects";

type Handler = (request: Api.AnyRequest) => unknown;

export function fakeClient(handler: Handler, stored?: StoredUpdateState, backfill = 0, getState: () => unknown = serverState) {
    const delivered: unknown[] = [];
    const requests: Api.AnyRequest[] = [];
    let saved = stored;
    const log = { debug() {}, info() {}, warn() {}, error() {} };
    const client = {
        _log: log,
        _bot: false,
        _catchUp: true,
        _destroyed: false,
        _channelPollInterval: 1000,
        _channelPollRequestInterval: 0,
        _channelPollConcurrency: new TelegramClient(new MemorySession(), 1, "hash", {})._channelPollConcurrency,
        _channelGapBackfill: backfill,
        _entityCache: { add() {} },
        _reloadConfig: async () => {},
        _updateDispatcher: {
            dispatch: async (update: unknown) => {
                delivered.push(update);
            },
        },
        session: {
            processEntities: async () => {},
            getUpdateState: () => saved,
            setUpdateState: (state: StoredUpdateState | undefined) => {
                saved = state;
            },
        },
        updates: {
            authorizationError: undefined,
            _suspendAuthorization: () => false,
            _resume() {},
            _pause() {},
        },
        getInputEntity: async (peer: Api.PeerChannel) => new Api.InputPeerChannel({ channelId: peer.channelId, accessHash: bigInt(1) }),
        invoke: async (request: Api.AnyRequest, _dcId: undefined, { timeout }: { timeout: number; maxRetryCount?: number }) => {
            const isState = request instanceof Api.updates.GetState;
            if (!isState) requests.push(request);
            let timer: NodeJS.Timeout | undefined;
            const late = new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("no answer")), timeout);
            });
            const answer = async () => (isState ? getState() : handler(request));
            return Promise.race([answer(), late]).finally(() => clearTimeout(timer));
        },
    };
    const manager = new UpdateManager(client as unknown as TelegramClient);
    return { client, manager, delivered, requests, saved: () => saved };
}

export const ids = (updates: unknown[]) =>
    updates.filter((update) => !(update instanceof UpdateGap)).map((update) => (update as { message?: { id: number } }).message?.id);
export const differences = (requests: Api.AnyRequest[]) => requests.filter((request) => request instanceof Api.updates.GetChannelDifference) as Api.updates.GetChannelDifference[];

export const gaps = (updates: unknown[]) => updates.filter((update): update is UpdateGap => update instanceof UpdateGap).map(({ previousPts, pts }) => [previousPts, pts]);

export async function running(handler: Handler, stored?: StoredUpdateState, backfill = 0) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(handler, stored, backfill);
    fake.manager.start();
    await fake.manager.ensureState();
    await vi.advanceTimersByTimeAsync(0);
    return fake;
}
