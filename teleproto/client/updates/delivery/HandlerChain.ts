import type { TelegramClient } from "../../TelegramClient";
import { runInTurn, type UpdateMiddleware } from "./middleware";
import type { AnyUpdate } from "./updateNames";

export class HandlerChain {
    onError?: (error: Error, update?: AnyUpdate) => unknown;
    private readonly chain: UpdateMiddleware[] = [];
    private readonly independent = new Set<UpdateMiddleware>();
    private readonly registered = new Map<UpdateMiddleware, UpdateMiddleware[]>();

    constructor(readonly client: TelegramClient) {}

    get isEmpty(): boolean {
        return !this.chain.length && !this.independent.size;
    }

    get all(): UpdateMiddleware[] {
        return [...this.chain, ...this.independent];
    }

    add(middleware: UpdateMiddleware, isIndependent = false): void {
        if (isIndependent) this.independent.add(middleware);
        else this.chain.push(middleware);
        this.client._updateDispatcher.handlerAdded();
    }

    register(middleware: UpdateMiddleware, handlers: UpdateMiddleware[], isIndependent?: boolean): void {
        this.registered.set(middleware, handlers);
        this.add(middleware, isIndependent);
    }

    remove(middleware: UpdateMiddleware): void {
        this.registered.delete(middleware);
        this.independent.delete(middleware);
        const index = this.chain.indexOf(middleware);
        if (index >= 0) this.chain.splice(index, 1);
    }

    removeHandler(handler: UpdateMiddleware): void {
        this.remove(handler);
        for (const [middleware, handlers] of this.registered) if (handlers.includes(handler)) this.remove(middleware);
    }

    clear(): void {
        this.chain.length = 0;
        this.independent.clear();
        this.registered.clear();
        this.onError = undefined;
    }

    run(update: AnyUpdate): Promise<unknown> {
        const branches = [[...this.chain], ...Array.from(this.independent, (middleware) => [middleware])];
        const runBranch = async (middleware: UpdateMiddleware[]) => {
            try {
                await runInTurn(middleware, update, async () => {});
            } catch (error) {
                await this.report(error as Error, update);
            }
        };
        return Promise.all(branches.map(runBranch));
    }

    async report(error: Error, update?: AnyUpdate): Promise<void> {
        let latest = error;
        if (this.onError) {
            try {
                await this.onError(error, update);
                return;
            } catch (failure) {
                latest = failure as Error;
            }
        }
        if (this.client._errorHandler) {
            try {
                await this.client._errorHandler(latest);
                return;
            } catch (failure) {
                latest = failure as Error;
            }
        }
        this.client._log.error(`Error in the update chain: ${latest}`);
    }
}
