import { AuthKeyUnregisteredError } from "../../../errors";
import type { Api } from "../../../tl";
import type { DataCenter } from "../DataCenter";
import type { RequestBook } from "../requests/RequestBook";
import type { RequestState } from "../requests/RequestState";
import type { SessionEvents } from "../SessionEvents";
import type { SessionOptions } from "../SessionOptions";
import { SessionReplacedError, SessionStopped } from "../SessionStopped";
import type { Verdict } from "./KeyTrust";
import type { SessionKeys } from "./SessionKeys";

const OWN_QUESTIONS = new Set(["help.GetConfig", "help.GetAppConfig", "help.GetCdnConfig"]);
const SIGN_INS = new Set([
    "auth.SendCode",
    "auth.ImportBotAuthorization",
    "auth.ExportLoginToken",
    "auth.ImportLoginToken",
    "auth.ImportWebTokenAuthorization",
    "auth.InitPasskeyLogin",
    "auth.InitFirebasePnvLogin",
]);

function needsNoLogin(name: string): boolean {
    return SIGN_INS.has(name) || (/^(help|langpack)\./.test(name) && !OWN_QUESTIONS.has(name));
}

export class RefusedLogin {
    isSuspended = false;

    constructor(
        private readonly dc: DataCenter,
        private readonly keys: SessionKeys,
        private readonly book: RequestBook,
        private readonly events: SessionEvents,
        private readonly options: SessionOptions
    ) {}

    get isAtHome(): boolean {
        return this.options.isHome?.() ?? this.options.isMainSender;
    }

    admit({ request }: RequestState): boolean {
        if (!this.isSuspended) return true;
        if (!needsNoLogin(request.className)) return false;
        this.keys.giveUpLogin();
        return true;
    }

    refusalOf({ request }: RequestState): Error {
        return new AuthKeyUnregisteredError({ request: request as Api.AnyRequest });
    }

    lost(why: string): SessionStopped {
        return new SessionStopped(new SessionReplacedError(`The login at dc ${this.dc.dcId} is lost: ${why}`), "auth-broken");
    }

    accepted(): boolean {
        const wasSuspended = this.isSuspended;
        this.isSuspended = false;
        return wasSuspended;
    }

    async keyRefused(verdict: Verdict) {
        if (verdict === "kept") return;
        if (!this.options.isMainSender) throw this.lost("the server does not know the key");
        if (!this.isSuspended) this.events.broken();
        this.isSuspended = verdict === "suspended";
        if (this.isSuspended) return this.book.failAll((state) => this.refusalOf(state));
        this.options.logger.warn(`dc ${this.dc.dcId} does not know the auth key, dropping it`);
        await this.keys.forget();
        await this.events.keyChanged(undefined);
    }
}
