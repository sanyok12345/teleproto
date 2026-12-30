import { Api } from "../../tl";
import type { NextCodeDeliveryType, SentCodeInfo } from "../methods/auth";
import type { TelegramClient } from "../TelegramClient";
import { resendCode } from "./loginCode";

type CodeDelivery = Omit<SentCodeInfo, "nextType" | "timeout" | "resend" | "raw">;

const NEXT_DELIVERY: Record<Api.auth.TypeCodeType["className"], NextCodeDeliveryType> = {
    "auth.CodeTypeSms": "sms",
    "auth.CodeTypeCall": "call",
    "auth.CodeTypeFlashCall": "flashCall",
    "auth.CodeTypeMissedCall": "missedCall",
    "auth.CodeTypeFragmentSms": "fragment",
};

function deliveryOf(type: Api.auth.TypeSentCodeType): CodeDelivery {
    switch (type.className) {
        case "auth.SentCodeTypeApp":
            return { type: "app", length: type.length };
        case "auth.SentCodeTypeSms":
        case "auth.SentCodeTypeFirebaseSms":
            return { type: "sms", length: type.length };
        case "auth.SentCodeTypeCall":
            return { type: "call", length: type.length };
        case "auth.SentCodeTypeFlashCall":
            return { type: "flashCall", pattern: type.pattern };
        case "auth.SentCodeTypeMissedCall":
            return { type: "missedCall", prefix: type.prefix, length: type.length };
        case "auth.SentCodeTypeFragmentSms":
            return { type: "fragment", url: type.url, length: type.length };
        case "auth.SentCodeTypeSmsWord":
            return { type: "smsWord", beginning: type.beginning };
        case "auth.SentCodeTypeSmsPhrase":
            return { type: "smsPhrase", beginning: type.beginning };
    }
    throw new Error("Unexpected code delivery type " + type.className);
}

function toSentCodeInfo(sentCode: Api.auth.SentCode, resend: () => Promise<SentCodeInfo>): SentCodeInfo {
    const { type, nextType, timeout } = sentCode;
    return { ...deliveryOf(type), nextType: nextType && NEXT_DELIVERY[nextType.className], timeout, resend, raw: sentCode };
}

export class PhoneCode {
    authorization?: Api.auth.TypeAuthorization;

    constructor(
        private readonly client: TelegramClient,
        private readonly phoneNumber: string,
        private sentCode: Api.auth.SentCode
    ) {}

    get hash(): string {
        return this.sentCode.phoneCodeHash;
    }

    describe(): SentCodeInfo {
        return toSentCodeInfo(this.sentCode, this.resend);
    }

    private readonly resend = async (): Promise<SentCodeInfo> => {
        const next = await resendCode(this.client, this.phoneNumber, this.sentCode);
        if (next instanceof Api.auth.SentCodeSuccess) {
            this.authorization = next.authorization;
            throw new Error("Login completed while resending the code");
        }
        if (!(next instanceof Api.auth.SentCode)) throw new Error("Unexpected resend result " + next.className);
        const info = toSentCodeInfo(next, this.resend);
        this.sentCode = next;
        return info;
    };
}
