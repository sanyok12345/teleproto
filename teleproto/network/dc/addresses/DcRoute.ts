import type { Connection } from "../../connection/Connection";
import type { Candidate, Route } from "../../session/connecting/Route";
import { readProxySecret } from "../../transport/MTProxyTransport";
import type { DcAddress } from "./builtInAddresses";
import type { DcAddressBook } from "./DcAddressBook";

export interface ConnectionFactory {
    readonly isProxied: boolean;
    readonly hidesAddress: boolean;
    create(address: DcAddress): Connection;
}

export interface RouteOptions {
    readonly isMedia?: boolean;
    saved?(): DcAddress | undefined;
    wanted?(): DcAddress | undefined;
}

export class DcRoute implements Route {
    constructor(
        private readonly dcId: number,
        private readonly addresses: DcAddressBook,
        private readonly factory: ConnectionFactory,
        private readonly options: RouteOptions = {}
    ) {}

    get isProxied(): boolean {
        return this.factory.isProxied;
    }

    next(isLast: boolean): Candidate {
        const { factory, options: { isMedia, saved, wanted } } = this;
        const own = wanted?.();
        const { address, health, needsCheck } = this.addresses.pick(this.dcId, isMedia, { first: own ?? saved?.(), isOwn: !!own, isLast });
        const hasFakeTls = !!address.secret && !!readProxySecret(address.secret).fakeTlsDomain;
        return { connection: factory.create(address), health, needsCheck: needsCheck && !factory.hidesAddress, isDirect: !factory.isProxied && !hasFakeTls };
    }
}
