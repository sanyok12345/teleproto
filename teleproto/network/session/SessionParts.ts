import type { AttemptLimits } from "./connecting/AttemptLimits";
import type { DataCenter } from "./DataCenter";
import type { RefusedLogin } from "./keys/RefusedLogin";
import type { SessionKeys } from "./keys/SessionKeys";
import type { Activity } from "./link/Activity";
import type { RequestBook } from "./requests/RequestBook";
import type { SessionEvents } from "./SessionEvents";
import type { SessionOptions } from "./SessionOptions";
import type { SessionState } from "./SessionState";

export interface SessionParts {
    readonly options: SessionOptions;
    readonly dc: DataCenter;
    readonly state: SessionState;
    readonly events: SessionEvents;
    readonly book: RequestBook;
    readonly keys: SessionKeys;
    readonly login: RefusedLogin;
    readonly activity: Activity;
    readonly limits: AttemptLimits;
}
