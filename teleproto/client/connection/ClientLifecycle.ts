import type { Session } from "../../sessions";
import { ConfiguredClient } from "../options/ConfiguredClient";

type LifecycleEvent = "connecting" | "connect" | "disconnect" | "reconnecting" | "reconnect" | "destroy";
type LifecycleHandler = () => void | Promise<void>;

export abstract class ClientLifecycle<S extends Session = Session> extends ConfiguredClient<S> {
    /** @hidden */
    _destroyed = false;
    /** @hidden */
    public _errorHandler?: (error: Error) => Promise<void>;
    private readonly _lifecycleHandlers = new Map<LifecycleEvent, Set<LifecycleHandler>>();
    private _connectionEvent: LifecycleEvent = "disconnect";

    /** Runs when the main sender starts connecting, including reconnections. */
    onConnecting(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("connecting", handler);
    }

    /** Runs when the main transport connects; account sign-in may still be required. */
    onConnect(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("connect", handler);
    }

    /** Runs when the main transport disconnects, manually or during recovery. */
    onDisconnect(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("disconnect", handler);
    }

    /** Runs once when an automatic reconnect cycle starts. */
    onReconnecting(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("reconnecting", handler);
    }

    /**
     * Runs after an automatic reconnection, once Telegram has answered and the updates missed meanwhile, if any, were
     * asked for; does not await application handlers.
     */
    onReconnect(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("reconnect", handler);
    }

    /** Runs once after client resources and subscriptions have been released. */
    onDestroy(handler: LifecycleHandler): () => void {
        return this._subscribeLifecycle("destroy", handler);
    }

    /**
     * Custom error handler for the client
     * @example
     * ```ts
     * client.onError = async (error)=>{
     *         console.log("error is",error)
     *     }
     * ```
     */
    set onError(handler: (error: Error) => Promise<void>) {
        this._errorHandler = async (error: Error) => {
            try {
                await handler(error);
            } catch (e: any) {
                e.message = `Error ${e.message} thrown while handling top-level error: ${error.message}`;
                this._log.error(e.message, e);
            }
        };
    }

    /** @hidden */
    _handleConnectionLifecycle(event: "connecting" | "connect" | "disconnect" | "reconnecting"): void {
        if (this._destroyed && event !== "disconnect") return;
        if (event === this._connectionEvent) return;
        this._connectionEvent = event;
        this._emitLifecycle(event);
    }

    protected _emitLifecycle(event: LifecycleEvent): void {
        for (const handler of this._lifecycleHandlers.get(event) ?? []) {
            queueMicrotask(() => void this._runLifecycleHandler(event, handler));
        }
    }

    protected _endLifecycle(): void {
        this._emitLifecycle("destroy");
        this._lifecycleHandlers.clear();
    }

    private _subscribeLifecycle(event: LifecycleEvent, handler: LifecycleHandler): () => void {
        if (typeof handler !== "function") throw new TypeError("Lifecycle handler must be a function");
        if (this._destroyed) throw new Error("Cannot subscribe to a destroyed client");
        const handlers = this._lifecycleHandlers.get(event) ?? new Set();
        this._lifecycleHandlers.set(event, handlers.add(handler));
        return () => void handlers.delete(handler);
    }

    private async _runLifecycleHandler(event: LifecycleEvent, handler: LifecycleHandler): Promise<void> {
        if (this._destroyed && event !== "destroy" && event !== "disconnect") return;
        try {
            await handler();
        } catch (error) {
            this._log.error(`${event} handler failed`, error);
            await this._reportLifecycleError(error as Error);
        }
    }

    private async _reportLifecycleError(error: Error): Promise<void> {
        try {
            await this._errorHandler?.(error);
        } catch (handlerError) {
            this._log.error("Lifecycle error handler failed", handlerError);
        }
    }
}
