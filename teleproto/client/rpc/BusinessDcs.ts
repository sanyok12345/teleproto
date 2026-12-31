import { Api } from "../../tl";

export class BusinessDcs {
    private readonly known = new Map<string, number>();

    learnFrom(updates: readonly Api.TypeUpdate[]) {
        for (const update of updates) {
            if (update instanceof Api.UpdateBotBusinessConnect) this.known.set(update.connection.connectionId, update.connection.dcId);
        }
    }

    moved({ connectionId }: Api.InvokeWithBusinessConnection, dcId: number) {
        this.known.set(connectionId, dcId);
    }

    of(request: Api.AnyRequest): number | undefined {
        return request instanceof Api.InvokeWithBusinessConnection ? this.known.get(request.connectionId) : undefined;
    }
}
