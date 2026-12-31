import { SessionReplacedError } from "../../../network/session/SessionStopped";
import type { Rule } from "../Call";

export const replacedSession: Rule = (error, { ownTarget }) => error instanceof SessionReplacedError && !ownTarget;
