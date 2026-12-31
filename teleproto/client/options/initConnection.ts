import type { ResolvedTransport } from "../../network/transport/Transport";
import { system } from "../../platform";
import { Api } from "../../tl";
import { jsonEntries } from "../jsonValues";
import type { TelegramClientParams } from "./TelegramClientParams";

const QUARTER_OF_AN_HOUR_S = 900;
const LARGEST_OFFSET_S = 15 * 3600;

export function describeApp(apiId: number, params: TelegramClientParams, clientProxy: ResolvedTransport["clientProxy"]): Api.InitConnection {
    return new Api.InitConnection({
        apiId,
        deviceModel: params.deviceModel || system.deviceModel() || "Unknown",
        systemVersion: params.systemVersion || system.systemVersion() || "1.0",
        appVersion: params.appVersion || "1.0",
        langCode: params.langCode || "en",
        langPack: params.langPack || "",
        systemLangCode: params.systemLangCode || "en",
        proxy: clientProxy && new Api.InputClientProxy(clientProxy),
    });
}

export function appParams(initParams: TelegramClientParams["initParams"]): Api.JsonObjectValue[] {
    return jsonEntries({ tz_offset: timeZoneOffset(), ...initParams });
}

function timeZoneOffset(): number {
    const seconds = -new Date().getTimezoneOffset() * 60;
    if (Math.abs(seconds) >= LARGEST_OFFSET_S) return 0;
    return Math.trunc(seconds / QUARTER_OF_AN_HOUR_S) * QUARTER_OF_AN_HOUR_S || 0;
}

export function initConnection(app: Api.InitConnection, params: Api.JsonObjectValue[], query: Api.AnyRequest): Api.InitConnection {
    const { apiId, deviceModel, systemVersion, appVersion, systemLangCode, proxy } = app;
    const hasLanguage = !!app.langPack && !app.langCode.startsWith("X");
    return new Api.InitConnection({
        apiId,
        deviceModel,
        systemVersion,
        appVersion,
        systemLangCode,
        langPack: hasLanguage ? app.langPack : "",
        langCode: hasLanguage ? app.langCode || "en" : "",
        proxy,
        params: params.length ? new Api.JsonObject({ value: params }) : undefined,
        query,
    });
}

export function anonymousInitConnection({ apiId, appVersion, systemLangCode }: Api.InitConnection, query: Api.AnyRequest): Api.InitConnection {
    const unknown = { deviceModel: "n/a", systemVersion: "n/a", langPack: "", langCode: "" };
    return new Api.InitConnection({ apiId, appVersion, systemLangCode, ...unknown, query });
}
