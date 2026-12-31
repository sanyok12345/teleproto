import type { WithUpdateContext } from "./UpdateContext";
import type { AnyUpdate } from "./updateNames";

/** Passes the update on. A handler that never calls it consumes the update. */
export type NextFn = () => Promise<void>;

/**
 * One link of the chain: receives the update and `next`.
 *
 * `next()` runs the handlers behind it and waits for them, so work can happen
 * before and after; returning without it ends the chain for that update.
 */
export type UpdateMiddleware<T = any> = (update: WithUpdateContext<T>, next: NextFn) => unknown | Promise<unknown>;

export async function runInTurn(handlers: readonly UpdateMiddleware[], update: AnyUpdate, next: NextFn): Promise<void> {
    let last = -1;
    const run = async (index: number): Promise<void> => {
        if (index <= last) throw new Error("next() called multiple times");
        last = index;
        if (index >= handlers.length) return next();
        await handlers[index](update, () => run(index + 1));
    };
    await run(0);
}

export function compose(handler: UpdateMiddleware | UpdateMiddleware[]): UpdateMiddleware {
    const handlers = [handler].flat();
    if (handlers.some((item) => typeof item !== "function")) throw new TypeError("Update handler must be a function");
    return Array.isArray(handler) ? (update, next) => runInTurn(handlers, update, next) : handler;
}
