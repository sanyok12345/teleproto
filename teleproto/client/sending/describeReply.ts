import type { Api } from "../../tl";
import { updatesOf } from "../updates/state/updateKinds";

export function describeReply(reply: Api.TypeUpdates): string {
    const kinds = updatesOf(reply).map(({ className, message }: any) => {
        const kind = message?.className;
        return kind && kind !== "Message" ? `${className}(${kind})` : className;
    });
    return kinds.join(", ") || "no updates";
}
